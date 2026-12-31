import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Minus, Plus, X, FileImage } from 'lucide-react'
import {
  getDocument,
  PDFWorker,
  type PDFDocumentProxy,
  type PDFDocumentLoadingTask,
  type RenderTask,
} from 'pdfjs-dist'
import type { Project } from './bridge'
import './asset-viewer.css'

interface Props {
  project: Project
  name: string
  close: () => void
}
type Source = PDFDocumentProxy | ImageBitmap
const local = (name: string) => new URL(name, document.baseURI).href

export function AssetViewer({ project, name, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const area = useRef<HTMLDivElement>(null)
  const [source, setSource] = useState<Source>()
  const [page, setPage] = useState(1)
  const [zoom, setZoom] = useState(1)
  const [problem, setProblem] = useState('')
  const [size, resize] = useState({ w: 0, h: 0 })
  const pages = source && 'numPages' in source ? source.numPages : 1

  useLayoutEffect(() => {
    const box = dialog.current!
    box.showModal()
    const observer = new ResizeObserver(([entry]) =>
      resize({ w: entry.contentRect.width, h: entry.contentRect.height }),
    )
    observer.observe(area.current!)
    return () => {
      observer.disconnect()
      box.close()
    }
  }, [])

  useEffect(() => {
    let gone = false,
      port: Worker | undefined,
      worker: PDFWorker | undefined,
      task: PDFDocumentLoadingTask | undefined,
      image: ImageBitmap | undefined
    setProblem('')
    setSource(undefined)
    setPage(1)
    setZoom(1)
    async function open() {
      const { mime, bytes } = await window.studio.asset(
        project.id,
        name,
        project.figureEdits?.[name],
      )
      if (gone) return
      if (mime === 'application/pdf') {
        port = new Worker(local('pdf.worker.mjs'), { type: 'module' })
        worker = PDFWorker.fromPort({ port })
        task = getDocument({
          data: new Uint8Array(bytes),
          worker,
          isEvalSupported: false,
          cMapUrl: local('cmaps/'),
          cMapPacked: true,
          standardFontDataUrl: local('standard_fonts/'),
          maxImageSize: 24_000_000,
          stopAtErrors: true,
          enableXfa: false,
        })
        const doc = await task.promise
        if (!gone) setSource(doc)
      } else {
        image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: mime }))
        if (gone) image.close()
        else setSource(image)
      }
    }
    open().catch((error) => {
      if (!gone)
        setProblem(
          String(error).replace(/^Error: (?:Error invoking remote method .*?: Error: )?/, ''),
        )
    })
    return () => {
      gone = true
      image?.close()
      void task?.destroy().catch(() => {})
      worker?.destroy()
      port?.terminate()
    }
  }, [project.id, name, project.figureEdits?.[name]])

  useEffect(() => {
    const host = area.current!
    host.replaceChildren()
    if (!source || size.w <= 0 || size.h <= 0) return
    setProblem('')
    let gone = false,
      render: RenderTask | undefined
    async function draw(src: Source) {
      const pdf = 'numPages' in src ? await src.getPage(page) : undefined
      if (gone) return
      const { width, height } = pdf ? pdf.getViewport({ scale: 1 }) : (src as ImageBitmap)
      if (!Number.isFinite(width + height) || width <= 0 || height <= 0) throw Error()
      const fit = Math.min(size.w / width, size.h / height) * zoom
      const scale = Math.min(
        fit * Math.max(window.devicePixelRatio, 2),
        8192 / Math.max(width, height),
        Math.sqrt(10_000_000 / (width * height)),
      )
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(width * scale)
      canvas.height = Math.ceil(height * scale)
      canvas.style.width = width * fit + 'px'
      canvas.style.height = height * fit + 'px'
      canvas.setAttribute('aria-label', name + ' · Page ' + page)
      const ctx = canvas.getContext('2d')!
      if (pdf) {
        render = pdf.render({ canvasContext: ctx, viewport: pdf.getViewport({ scale }) })
        await render.promise
      } else ctx.drawImage(src as ImageBitmap, 0, 0, canvas.width, canvas.height)
      if (gone) return
      host.replaceChildren(canvas)
      host.scrollLeft = (host.scrollWidth - host.clientWidth) / 2
      host.scrollTop = (host.scrollHeight - host.clientHeight) / 2
    }
    draw(source).catch(() => {
      if (!gone) setProblem('Unable to display this page.')
    })
    return () => {
      gone = true
      render?.cancel()
    }
  }, [source, size, page, zoom, name])

  return (
    <dialog
      ref={dialog}
      className="asset-viewer"
      aria-label={'Preview ' + name}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') setPage((n) => Math.max(n - 1, 1))
        if (e.key === 'ArrowRight') setPage((n) => Math.min(n + 1, pages))
      }}
    >
      <div className="asset-tools">
        <FileImage />
        <strong title={name}>{name}</strong>
        <span>Read-only</span>
        <div className="grow" />
        <button
          className="icon"
          aria-label="Previous asset page"
          disabled={page === 1}
          onClick={() => setPage(page - 1)}
        >
          <ChevronLeft />
        </button>
        <span aria-label="Asset page">
          {page} / {pages}
        </span>
        <button
          className="icon"
          aria-label="Next asset page"
          disabled={page >= pages}
          onClick={() => setPage(page + 1)}
        >
          <ChevronRight />
        </button>
        <button
          className="icon"
          aria-label="Zoom asset out"
          disabled={!source || zoom <= 0.5}
          onClick={() => setZoom(zoom - 0.25)}
        >
          <Minus />
        </button>
        <button
          title="Fit to window"
          aria-label="Fit asset"
          disabled={!source}
          onClick={() => setZoom(1)}
        >
          {zoom === 1 ? 'Fit' : Math.round(zoom * 100) + '%'}
        </button>
        <button
          className="icon"
          aria-label="Zoom asset in"
          disabled={!source || zoom >= 4}
          onClick={() => setZoom(zoom + 0.25)}
        >
          <Plus />
        </button>
        <button
          className="icon"
          autoFocus
          aria-label="Close asset preview"
          title="Close (Esc)"
          onClick={close}
        >
          <X />
        </button>
      </div>
      <div className="asset-paper" ref={area} />
      {(problem || !source) && (
        <p role={problem ? 'alert' : 'status'}>{problem || 'Opening preview…'}</p>
      )}
    </dialog>
  )
}
