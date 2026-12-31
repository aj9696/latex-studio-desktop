import { useEffect, useMemo, useState } from 'react'
import { getDocument, PDFWorker, type PDFDocumentLoadingTask } from 'pdfjs-dist'
import type { Frozen } from './snapshot-types'
import type { SyncPoint } from './compiler'
import { occurrences, sourcePoint, type Change, type Position } from './compare'

type Figure = { src: string; width: number; height: number; unit: string }
const local = (name: string) => new URL(name, document.baseURI).href
function useFigure(name?: string, data?: Uint8Array) {
  const [figure, set] = useState<Figure>()
  const [issue, note] = useState('')
  useEffect(() => {
    let closed = false,
      port: Worker | undefined,
      worker: PDFWorker | undefined,
      task: PDFDocumentLoadingTask | undefined,
      url: string | undefined
    const open = async () => {
      if (!name || !data) {
        note('Missing in this revision.')
        return
      }
      if (/\.pdf$/i.test(name)) {
        port = new Worker(local('pdf.worker.mjs'), { type: 'module' })
        worker = PDFWorker.fromPort({ port })
        task = getDocument({
          data: new Uint8Array(data),
          worker,
          isEvalSupported: false,
          maxImageSize: 24_000_000,
          stopAtErrors: true,
          cMapUrl: local('cmaps/'),
          cMapPacked: true,
          standardFontDataUrl: local('standard_fonts/'),
        })
        const doc = await task.promise
        const page = await doc.getPage(1)
        const { width, height } = page.getViewport({ scale: 1 })
        const viewport = page.getViewport({ scale: Math.min(2, 2048 / Math.max(width, height)) })
        const canvas = document.createElement('canvas')
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        await page.render({ viewport, canvasContext: canvas.getContext('2d')! }).promise
        if (!closed)
          set({
            src: canvas.toDataURL(),
            width: Math.round(width),
            height: Math.round(height),
            unit: 'pt · Page 1 of ' + doc.numPages,
          })
      } else if (/\.(png|jpe?g)$/i.test(name)) {
        const blob = new Blob([new Uint8Array(data)], {
          type: /\.png$/i.test(name) ? 'image/png' : 'image/jpeg',
        })
        const bitmap = await createImageBitmap(blob)
        try {
          if (closed) return
          const { width, height } = bitmap
          if (width * height > 24_000_000) {
            note('Image exceeds 24 megapixels.')
            return
          }
          url = URL.createObjectURL(blob)
          set({ src: url, width, height, unit: 'px' })
        } finally {
          bitmap.close()
        }
      } else note('Preview available for PNG, JPEG and PDF only.')
    }
    open().catch(() => {
      if (!closed) note('This figure could not be decoded.')
    })
    return () => {
      closed = true
      if (url) URL.revokeObjectURL(url)
      void task?.destroy().catch(() => {})
      worker?.destroy()
      port?.terminate()
    }
  }, [name, data])
  return { figure, issue }
}

export function FigurePair({
  a,
  b,
  selected,
  maps,
  locate,
}: {
  a: Frozen
  b: Frozen
  selected: Change
  maps: SyncPoint[][]
  locate: (side: number, pos: Position) => void
}) {
  const left = useFigure(selected.a, selected.a ? a.assets[selected.a] : undefined)
  const right = useFigure(selected.b, selected.b ? b.assets[selected.b] : undefined)
  const [wipe, toggle] = useState(false)
  const [edge, slide] = useState(50)
  const list = useMemo(
    () => [
      selected.a ? occurrences(a, selected.a) : [],
      selected.b ? occurrences(b, selected.b) : [],
    ],
    [a, b, selected],
  )
  const width = Math.max(left.figure?.width || 1, right.figure?.width || 1)
  const height = Math.max(left.figure?.height || 1, right.figure?.height || 1)
  const image = (figure: Figure, side: number) => (
    <image
      href={figure.src}
      width={figure.width}
      height={figure.height}
      x={(width - figure.width) / 2}
      y={(height - figure.height) / 2}
      clipPath={side && wipe ? 'url(#wipe-clip)' : undefined}
    />
  )
  return (
    <div className="figure-compare">
      <div className="figure-metadata">
        {[left, right].map(({ figure, issue }, i) => {
          const name = i ? selected.b : selected.a
          const bytes = name ? (i ? b : a).assets[name]?.length : undefined
          return (
            <div key={i}>
              <strong>
                {i ? 'B' : 'A'} · {name ?? 'Absent'}
              </strong>
              <p>
                {bytes !== undefined && bytes.toLocaleString() + ' bytes · '}
                {figure
                  ? figure.width + ' × ' + figure.height + ' ' + figure.unit
                  : issue || 'Loading…'}
              </p>
              {!!name && !list[i].length && <small>No unambiguous graphic reference.</small>}
              {list[i].map((pos) => {
                const point = sourcePoint(maps[i], pos)
                const page = point && Math.abs(pos.line - point.line) <= 5 ? point.page : undefined
                return (
                  <button key={pos.file + ':' + pos.line} onClick={() => locate(i, pos)}>
                    {pos.file} · {pos.line}
                    {page ? ' · Near page ' + page : ''}
                    {pos.caption ? ' · ' + pos.caption : ''}
                  </button>
                )
              })}
            </div>
          )
        })}
      </div>
      <div className="figure-controls">
        <span>
          {selected.status === 'Modified'
            ? 'Different file bytes'
            : selected.status === 'Same'
              ? 'Identical file bytes'
              : selected.status}
        </span>
        {left.figure && right.figure && (
          <>
            <button className="btn" aria-pressed={wipe} onClick={() => toggle(!wipe)}>
              {wipe ? 'Side by side' : 'Wipe'}
            </button>
            {wipe && (
              <input
                type="range"
                aria-label="Wipe position"
                min={0}
                max={100}
                value={edge}
                onChange={(e) => slide(+e.target.value)}
              />
            )}
          </>
        )}
      </div>
      <div className="figure-panes">
        {wipe && left.figure && right.figure ? (
          <svg viewBox={'0 0 ' + width + ' ' + height} role="img" aria-label="Figure overlay">
            <defs>
              <clipPath id="wipe-clip">
                <rect width={(edge * width) / 100} height={height} />
              </clipPath>
            </defs>
            {image(left.figure, 0)}
            <rect width={(edge * width) / 100} height={height} fill="white" />
            {image(right.figure, 1)}
            <line
              x1={(edge * width) / 100}
              x2={(edge * width) / 100}
              y1={0}
              y2={height}
              stroke="#317b93"
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        ) : (
          [left, right].map(({ figure, issue }, side) => (
            <div key={side}>
              {figure ? (
                <svg
                  viewBox={'0 0 ' + width + ' ' + height}
                  role="img"
                  aria-label={'Figure ' + (side ? 'B' : 'A')}
                >
                  {image(figure, side)}
                </svg>
              ) : (
                issue
              )}
            </div>
          ))
        )}
      </div>
    </div>
  )
}
