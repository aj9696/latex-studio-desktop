import { useEffect, useRef, useState } from 'react'
import { getDocument, PDFWorker } from 'pdfjs-dist'
const url = (file: string) => new URL(file, document.baseURI).href

export function TemplatePreview({ pdf }: { pdf: Uint8Array }) {
  const view = useRef<HTMLCanvasElement>(null)
  const [note, setNote] = useState('Rendering…')
  useEffect(() => {
    const port = new Worker(url('pdf.worker.mjs'), { type: 'module' })
    const worker = PDFWorker.fromPort({ port })
    const task = getDocument({
      worker,
      data: new Uint8Array(pdf),
      isEvalSupported: false,
      enableXfa: false,
      cMapUrl: url('cmaps/'),
      cMapPacked: true,
      standardFontDataUrl: url('standard_fonts/'),
      maxImageSize: 24_000_000,
    })
    let gone = false
    async function draw() {
      const doc = await task.promise
      const page = await doc.getPage(1)
      const canvas = view.current
      if (gone || !canvas) return
      const size = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: Math.min(1200 / size.width, 1800 / size.height) })
      canvas.width = viewport.width
      canvas.height = viewport.height
      await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise
      if (!gone) setNote('Page 1 of ' + doc.numPages + ' · Full build')
    }
    draw().catch(() => {
      if (!gone) setNote('This preview could not be displayed.')
    })
    return () => {
      gone = true
      void task.destroy().catch(() => {})
      worker.destroy()
      port.terminate()
    }
  }, [pdf])
  return (
    <figure className="recipe-preview">
      <canvas aria-label="Compiled template preview" ref={view} />
      <figcaption>{note}</figcaption>
    </figure>
  )
}
