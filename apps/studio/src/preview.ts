import {
  getDocument,
  PDFWorker,
  type PDFDocumentLoadingTask,
  type PDFPageProxy,
  type RenderTask,
} from 'pdfjs-dist'
import './preview.css'

export type PdfStatus = {
  kind: 'live' | 'preview' | 'unresolved' | 'document' | 'error'
  label: string
}

export interface PreviewCallbacks {
  /** Page and line are 1-based. SyncTeX positions are points from the top left. */
  jumpToSource(page: number, x: number, y: number, word?: { text: string; offset: number }): void
  jumpToDiagnostic(file: string, line: number): void
  reviewError?(): void
  region?(page: number, x: number, y: number, dataUrl: string, bottom: number, rect: number[]): void
  notify?(message: string): void
  painted?(): void
}

interface Sheet {
  page: PDFPageProxy
  node: HTMLDivElement
  top: number
  height: number
  scale: number
  paintedAt?: number
  drawing?: RenderTask
}

const gap = 16
const pointsToCss = 96 / 72
const positionHint = 'Click to highlight the matching source. Shift-drag to select an image.'

function element<K extends keyof HTMLElementTagNameMap>(tag: K, name: string, text = '') {
  const node = document.createElement(tag)
  node.className = 'ls-pdf-' + name
  node.textContent = text
  return node
}

function tool(label: string, path: string, action: () => void) {
  const button = element('button', 'tool')
  button.type = 'button'
  button.title = label
  button.setAttribute('aria-label', label)
  button.onclick = action
  if (path) {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('aria-hidden', 'true')
    const shape = document.createElementNS(ns, 'path')
    shape.setAttribute('d', path)
    svg.append(shape)
    button.append(svg)
  }
  return button
}

// A new canvas replaces its predecessor only when the whole page is ready.
async function draw(sheet: Sheet) {
  const { page, node, scale } = sheet
  if (sheet.drawing || sheet.paintedAt === scale) return
  const view = page.getViewport({ scale })
  const density = Math.min(
    Math.max(devicePixelRatio, 2),
    Math.sqrt(10_000_000 / (view.width * view.height)),
  )
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(view.width * density)
  canvas.height = Math.ceil(view.height * density)
  const task = page.render({
    viewport: view,
    canvasContext: canvas.getContext('2d', { alpha: false })!,
    transform: [density, 0, 0, density, 0, 0],
  })
  sheet.drawing = task
  try {
    await task.promise
    if (sheet.drawing === task) {
      node.querySelector('canvas')?.remove()
      node.append(canvas)
      sheet.paintedAt = scale
    }
  } catch (error) {
    if (sheet.drawing === task) throw error
  } finally {
    if (sheet.drawing === task) sheet.drawing = undefined
  }
}

function release(sheet: Sheet) {
  sheet.drawing?.cancel()
  sheet.drawing = undefined
  sheet.node.replaceChildren()
  sheet.paintedAt = undefined
}

function localAsset(relative: string) {
  return new URL(relative, document.baseURI).href
}

export class PdfPreview {
  private readonly root = element('div', 'root')
  private readonly viewport = element('div', 'viewport')
  private readonly stack = element('div', 'stack')
  private readonly status = element('span', 'state')
  private readonly notice = element('div', 'notice')
  private readonly blank = element('div', 'blank')
  private readonly pageNumber = element('input', 'current')
  private readonly count = element('span', 'count')
  private readonly back = tool('Previous page', 'm6 15 6-6 6 6', () => this.goto(this.index() - 1))
  private readonly next = tool('Next page', 'm6 9 6 6 6-6', () => this.goto(this.index() + 1))
  private readonly fit = tool('Fit page width', '', () => this.setZoom(undefined))
  private readonly minus = tool('Zoom out', 'M5 12h14', () => this.stepZoom(-1))
  private readonly plus = tool('Zoom in', 'M5 12h14 M12 5v14', () => this.stepZoom(1))
  private readonly observer: ResizeObserver
  private readonly port = new Worker(localAsset('pdf.worker.mjs'), { type: 'module' })
  private readonly worker: PDFWorker = PDFWorker.fromPort({ port: this.port })
  private active?: PDFDocumentLoadingTask
  private pending?: PDFDocumentLoadingTask
  private sheets: Sheet[] = []
  private zoom?: number
  private displayedLabel = ''
  private revision = 0
  private disposed = false
  private selecting = false
  private readonly selectRegion = tool(
    'Select PDF region (Shift-drag)',
    'M3 9V3h6 M15 3h6v6 M21 15v6h-6 M9 21H3v-6 M8 8h8v8H8z',
    () => {
      this.selecting = !this.selecting
      this.stack.classList.toggle('select-region', this.selecting)
      this.selectRegion.setAttribute('aria-pressed', String(this.selecting))
      if (this.selecting) this.callbacks.notify?.('Drag on the PDF, then choose Copy image.')
    },
  )

  constructor(
    mount: HTMLElement,
    private readonly callbacks: PreviewCallbacks,
  ) {
    const bar = element('div', 'toolbar')
    this.status.setAttribute('role', 'status')
    this.notice.setAttribute('role', 'alert')
    this.pageNumber.setAttribute('aria-label', 'Page number')
    this.pageNumber.inputMode = 'numeric'
    this.pageNumber.onfocus = () => this.pageNumber.select()
    this.pageNumber.onchange = () => {
      const n = Number(this.pageNumber.value)
      if (Number.isInteger(n)) this.goto(n - 1)
      this.pageNumber.blur()
    }
    this.pageNumber.onblur = () => {
      this.pageNumber.value = String(this.index() + 1)
    }
    this.pageNumber.onkeydown = (event) => {
      if (event.key === 'Escape') this.pageNumber.value = String(this.index() + 1)
      if (event.key === 'Enter' || event.key === 'Escape') this.pageNumber.blur()
    }
    bar.append(
      element('strong', 'title', 'PDF preview'),
      this.status,
      element('div', 'space'),
      this.selectRegion,
      this.back,
      this.pageNumber,
      this.count,
      this.next,
      element('span', 'divider'),
      this.minus,
      this.fit,
      this.plus,
    )
    this.viewport.tabIndex = 0
    this.viewport.setAttribute('role', 'region')
    this.viewport.setAttribute('aria-label', 'PDF preview. ' + positionHint)
    this.viewport.append(this.stack, this.blank)
    this.viewport.onscroll = () => this.refresh()
    this.viewport.addEventListener(
      'wheel',
      (event) => {
        if (!event.ctrlKey || !event.deltaY) return
        event.preventDefault()
        this.stepZoom(event.deltaY < 0 ? 1 : -1)
      },
      { passive: false },
    )
    this.root.append(bar, this.viewport, this.notice)
    mount.append(this.root)
    this.port.onerror = () => this.failed('Could not start the local PDF renderer.')
    this.observer = new ResizeObserver(() => this.setZoom(this.zoom))
    this.observer.observe(this.viewport)
    this.clear()
  }

  get open() {
    return !this.disposed
  }
  get visible() {
    return this.open && this.viewport.clientWidth > 0
  }
  get pageCount() {
    return this.sheets.length
  }
  get currentPage() {
    return this.sheets.length ? this.index() + 1 : 0
  }
  get currentDocumentLabel() {
    return this.displayedLabel
  }
  show() {
    this.root.hidden = false
  }

  async inspectPage(page: number, image: boolean): Promise<Record<string, unknown>> {
    const sheet = this.sheets[page - 1],
      rev = this.revision
    if (!sheet) throw Error('No such page.')
    const pdf = sheet.page,
      viewport = pdf.getViewport({ scale: 1 })
    const { items } = await pdf.getTextContent()
    const spans: Array<{ text: string; x: number; y: number; width: number; height: number }> = []
    let text = '',
      truncated = false
    for (const item of items) {
      if (!('str' in item)) continue
      if (text.length + item.str.length > 7000) {
        truncated = true
        break
      }
      text += item.str + (item.hasEOL ? '\n' : '')
      const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5])
      if (spans.length < 100 && item.str.trim())
        spans.push({
          text: item.str.slice(0, 90),
          x: Math.round(x),
          y: Math.round(y),
          width: Math.round(item.width),
          height: Math.round(item.height),
        })
    }
    const result: Record<string, unknown> = {
      page,
      width: viewport.width,
      height: viewport.height,
      units: 'PDF points from top left, baselines',
      text,
      truncated,
      spans,
    }
    if (image) {
      const { dataUrl } = await this.capturePage(page)
      if (dataUrl.length <= 2600000) result.dataUrl = dataUrl
      else result.imageUnavailable = 'Image too large. Ask the author for a crop.'
    }
    if (rev !== this.revision || this.sheets[page - 1] !== sheet) throw Error('Stale PDF.')
    return result
  }
  async capturePage(
    page = this.currentPage,
    crop?: number[],
  ): Promise<{ page: number; dataUrl: string }> {
    const sheet = this.sheets[page - 1]
    if (!sheet) throw new Error('No PDF page is available.')
    const key = this.revision
    const pdf = sheet.page
    const { width, height } = pdf.getViewport({ scale: 1 })
    const [left, top, w, h] = crop ?? [0, 0, 1, 1]
    const viewport = pdf.getViewport({ scale: Math.min(6, 1400 / Math.max(width * w, height * h)) })
    const image = document.createElement('canvas')
    image.width = Math.max(1, Math.floor(viewport.width * w))
    image.height = Math.max(1, Math.floor(viewport.height * h))
    await pdf.render({
      viewport,
      transform: [1, 0, 0, 1, -left * viewport.width, -top * viewport.height],
      canvasContext: image.getContext('2d', { alpha: false })!,
    }).promise
    if (key !== this.revision || sheet !== this.sheets[page - 1]) {
      throw new Error('The PDF changed. Select a new region.')
    }
    return { page, dataUrl: image.toDataURL('image/png') }
  }

  private state(kind: PdfStatus['kind'] | 'empty' | 'busy', label: string) {
    const description =
      kind === 'preview'
        ? 'References and page numbers may change while the full PDF builds.'
        : kind === 'unresolved'
          ? 'Check the build log for missing references before exporting.'
          : ''
    this.status.dataset.kind = kind
    this.status.title = description ? label + '. ' + description : label
    if (description) this.status.setAttribute('aria-description', description)
    else this.status.removeAttribute('aria-description')
    this.status.textContent = label
    this.notice.replaceChildren()
    this.blank.hidden = !!this.sheets.length
    this.stack.hidden = !this.sheets.length
    this.blank.textContent =
      kind === 'error'
        ? 'No successful preview yet.'
        : kind === 'busy'
          ? 'Typesetting the first page…'
          : 'Open a LaTeX project to see the PDF here.'
  }

  private invalidate() {
    this.revision++
    void this.pending?.destroy().catch(() => {})
    this.pending = undefined
  }

  updating() {
    this.invalidate()
    this.state('busy', 'Updating')
  }

  private pageBase = 0
  update(pdf: Uint8Array, status: PdfStatus, base = 0) {
    if (this.disposed) return
    this.updating()
    const key = this.revision
    this.render(pdf, key, status, base).catch((error) => {
      if (key === this.revision) this.failed('Could not display this PDF. ' + String(error))
    })
  }

  private async render(pdf: Uint8Array, key: number, status: PdfStatus, base: number) {
    // PDF.js transfers its input buffer to the worker. Leave the export buffer intact.
    const task = getDocument({
      data: new Uint8Array(pdf),
      worker: this.worker,
      isEvalSupported: false,
      cMapUrl: localAsset('cmaps/'),
      cMapPacked: true,
      standardFontDataUrl: localAsset('standard_fonts/'),
    })
    this.pending = task
    const doc = await task.promise
    if (key !== this.revision) return
    const pages = await Promise.all(
      Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1)),
    )
    if (key !== this.revision) return
    const sheets: Sheet[] = pages.map((page) => {
      const node = element('div', 'page')
      node.title = positionHint
      node.setAttribute('role', 'img')
      node.setAttribute('aria-label', 'Page ' + page.pageNumber)
      const sheet = { page, node, top: 0, height: 0, scale: 0 }
      // Warm only the page under the pointer. Reverse sync never waits for
      // extraction, and falls back to the mapped line for equations or images.
      let lookup:
        | ((x: number, y: number) => { text: string; offset: number } | undefined)
        | undefined
      node.onpointerenter = () => {
        node.onpointerenter = null
        const viewport = page.getViewport({ scale: 1 })
        if (viewport.rotation !== 0) return
        void page
          .getTextContent()
          .then(({ items }) => {
            if (key !== this.revision) return
            lookup = (x, y) => {
              for (const piece of items) {
                if (!('str' in piece) || !piece.str || piece.width <= 0 || piece.dir !== 'ltr')
                  continue
                const [left, base] = viewport.convertToViewportPoint(
                  piece.transform[4],
                  piece.transform[5],
                )
                if (
                  x < left ||
                  x > left + piece.width ||
                  y < base - piece.height ||
                  y > base + piece.height * 0.25
                )
                  continue
                const ctx = document.createElement('canvas').getContext('2d')
                if (!ctx) return
                ctx.font = '24px "Times New Roman",serif'
                const point = (ctx.measureText(piece.str).width * (x - left)) / piece.width
                for (const match of piece.str.matchAll(/[A-Za-z]{3,}/g)) {
                  const text = match[0],
                    start = ctx.measureText(piece.str.slice(0, match.index)).width
                  const d = point - start
                  if (d < 0 || d > ctx.measureText(text).width) continue
                  let offset = 0
                  while (
                    offset < text.length &&
                    d >
                      (ctx.measureText(text.slice(0, offset)).width +
                        ctx.measureText(text.slice(0, offset + 1)).width) /
                        2
                  )
                    offset++
                  return { text, offset }
                }
              }
            }
          })
          .catch(() => {})
      }
      node.onpointerdown = (event) => {
        if (event.button !== 0 || !event.isPrimary) return
        const bounds = node.getBoundingClientRect(),
          rev = this.revision
        const x0 = event.clientX - bounds.left,
          y0 = event.clientY - bounds.top
        node.setPointerCapture(event.pointerId)
        node.onlostpointercapture = () => {
          node.onpointermove = node.onpointerup = null
          node.querySelector('.ls-pdf-selection')?.remove()
        }
        if (!this.selecting && !event.shiftKey) {
          const moved = (e: PointerEvent) =>
            Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) > 4
          node.onpointermove = (e) => {
            if (moved(e)) node.onpointerup = null
          }
          node.onpointerup = (e) => {
            if (
              moved(e) ||
              rev !== this.revision ||
              e.shiftKey ||
              e.ctrlKey ||
              e.altKey ||
              e.metaKey
            )
              return
            const selection = window.getSelection()
            if (selection && !selection.isCollapsed && node.contains(selection.anchorNode)) return
            const x = x0 / sheet.scale,
              y = y0 / sheet.scale
            this.callbacks.jumpToSource(page.pageNumber, x, y, lookup?.(x, y))
          }
          return
        }
        event.preventDefault()
        const mask = element('div', 'selection')
        node.append(mask)
        const coords = (e: PointerEvent) => {
          const x = Math.max(0, Math.min(bounds.width, e.clientX - bounds.left)),
            y = Math.max(0, Math.min(bounds.height, e.clientY - bounds.top))
          return [Math.min(x, x0), Math.min(y, y0), Math.abs(x - x0), Math.abs(y - y0)]
        }
        node.onpointermove = (e) => {
          const [left, top, w, h] = coords(e)
          Object.assign(mask.style, {
            left: left + 'px',
            top: top + 'px',
            width: w + 'px',
            height: h + 'px',
          })
        }
        node.onpointerup = async (e) => {
          const [left, top, w, h] = coords(e)
          if (this.selecting) this.selectRegion.click()
          if (w < 8 || h < 8 || rev !== this.revision) return
          const px = (left + w / 2) / sheet.scale,
            py = (top + h / 2) / sheet.scale
          try {
            const rect = [
              left / bounds.width,
              top / bounds.height,
              w / bounds.width,
              h / bounds.height,
            ]
            const pic = await this.capturePage(page.pageNumber, rect)
            if (rev === this.revision)
              this.callbacks.region?.(pic.page, px, py, pic.dataUrl, (top + h) / sheet.scale, rect)
          } catch {
            this.callbacks.notify?.('PDF changed. Select the region again.')
          }
        }
      }
      return sheet
    })

    // Paint out of view, then swap atomically. Scrolling and resizing during a
    // build can change which pages must be ready at the instant of publication.
    for (;;) {
      this.layout(sheets)
      const y = this.offset(sheets, base)
      const missing = sheets.filter((s) => this.onScreen(s, y) && s.paintedAt !== s.scale)
      if (!missing.length) break
      await Promise.all(missing.map(draw))
      if (key !== this.revision) return
    }
    const y = this.offset(sheets, base)
    this.pageBase = base
    const previous = this.active
    this.active = task
    this.pending = undefined
    this.sheets.forEach(release)
    this.sheets = sheets
    this.stack.replaceChildren(...sheets.map((s) => s.node))
    this.displayedLabel = status.label
    this.state(status.kind, status.label)
    this.viewport.scrollTop = y
    this.refresh()
    void previous?.destroy().catch(() => {})
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (key === this.revision && this.visible) this.callbacks.painted?.()
      }),
    )
  }

  private layout(sheets: Sheet[]) {
    const maxWidth = sheets.reduce((w, s) => Math.max(w, s.page.getViewport({ scale: 1 }).width), 1)
    const scale = this.zoom ?? Math.max(0.1, (this.viewport.clientWidth - 2 * gap) / maxWidth)
    let y = gap
    for (const sheet of sheets) {
      if (scale !== sheet.scale && sheet.drawing) {
        sheet.drawing.cancel()
        sheet.drawing = undefined
      }
      const view = sheet.page.getViewport({ scale })
      sheet.top = y
      sheet.height = view.height
      sheet.scale = scale
      sheet.node.style.width = view.width + 'px'
      sheet.node.style.height = view.height + 'px'
      y += view.height + gap
    }
  }

  private onScreen(sheet: Sheet, y: number, buffer = 0) {
    return (
      sheet.top + sheet.height >= y - buffer &&
      sheet.top <= y + Math.max(1, this.viewport.clientHeight) + buffer
    )
  }

  private index() {
    const y = this.viewport.scrollTop
    const index = this.sheets.findIndex(
      (s) => s.top + s.height >= y + Math.min(s.height * 0.5, this.viewport.clientHeight * 0.35),
    )
    return index < 0 ? Math.max(0, this.sheets.length - 1) : index
  }

  // Anchor the top of the viewport to a page and fraction, not a raw pixel.
  private offset(next: Sheet[], base: number) {
    const y = this.viewport.scrollTop
    if (!this.sheets.length) return 0
    const i = this.sheets.findIndex((s) => s.top + s.height >= y)
    const old = this.sheets[i]
    const index = i + this.pageBase - base
    if (index < 0 || index >= next.length) return 0
    const target = next[index]
    if (!old || !target) return Math.max(0, next[next.length - 1].top - gap)
    return target.top + ((y - old.top) * target.height) / old.height
  }

  private setZoom(zoom?: number) {
    if (!this.sheets.length || !this.visible) return
    const { scrollTop, scrollLeft, clientWidth } = this.viewport
    const old = this.sheets[0].scale
    const index = this.index()
    // On a short final page, the viewport can start on the previous sheet.
    // Scaling that negative offset can accidentally change the page captured
    // for review. Keep the active sheet and its visible source coordinate.
    const delta = scrollTop - this.sheets[index].top
    this.zoom = zoom
    this.layout(this.sheets)
    const scale = this.sheets[0].scale
    if (scale !== old) {
      const offset = delta < 0 ? Math.max(-gap, delta) : (delta * scale) / old
      this.viewport.scrollTop = scrollTop ? this.sheets[index].top + offset : 0
    }
    this.viewport.scrollLeft = zoom
      ? ((scrollLeft + clientWidth / 2) * scale) / old - clientWidth / 2
      : 0
    this.refresh()
  }

  private stepZoom(direction: number) {
    if (!this.sheets.length) return
    const scale = this.sheets[0].scale
    this.setZoom(Math.max(0.2, Math.min(4, scale / pointsToCss + direction * 0.1)) * pointsToCss)
  }

  private refresh() {
    const { scrollTop, clientHeight } = this.viewport
    const current = this.index()
    const total = this.sheets.length
    const percent = total ? Math.round((100 * this.sheets[0].scale) / pointsToCss) : 0
    this.fit.textContent = total ? percent + '%' : 'Fit'
    this.fit.disabled = this.pageNumber.disabled = !total
    this.plus.disabled = !total || percent >= 400
    this.minus.disabled = !total || percent <= 20
    this.back.disabled = current === 0
    this.next.disabled = current + 1 >= total
    if (this.back.hidden !== (total <= 1)) {
      this.back.hidden = this.next.hidden = this.pageNumber.hidden = this.count.hidden = total <= 1
    }
    if (document.activeElement !== this.pageNumber)
      this.pageNumber.value = total ? String(current + 1) : '–'
    this.count.textContent = '/ ' + (total || '–')
    this.pageNumber.style.width = Math.max(3, String(total).length + 2) + 'ch'
    for (const sheet of this.sheets) {
      if (this.onScreen(sheet, scrollTop, 180)) {
        draw(sheet).catch((error) => {
          if (this.sheets.includes(sheet))
            this.failed('Could not render this page. ' + String(error))
        })
      } else if (
        (sheet.paintedAt || sheet.drawing) &&
        !this.onScreen(sheet, scrollTop, clientHeight)
      ) {
        release(sheet)
      }
    }
  }

  // Keyboard alternative to dragging a rectangle. A SyncTeX point may
  // represent the caption, so include the area above it for a graphic.
  async capturePassage(page: number, points: number[], figure: boolean) {
    const sheet = this.sheets[page - 1]
    if (!sheet || !points.length) throw Error('No matching page to capture yet.')
    const { height } = sheet.page.getViewport({ scale: 1 })
    const y = points.reduce((a, b) => Math.min(a, b))
    const start = Math.max(0, Math.min(1, (y - (figure ? height * 0.38 : 28)) / height))
    const end = Math.min(1, (points.reduce((a, b) => Math.max(a, b)) + 30) / height)
    if (end <= start) throw Error('Select another passage.')
    const rect = [0.04, start, 0.92, end - start]
    return { ...(await this.capturePage(page, rect)), rect }
  }

  private goto(index: number) {
    const sheet = this.sheets[index]
    if (!sheet) return
    this.viewport.scrollTop = sheet.top - gap
    this.refresh()
  }

  // Comparison links use the same page-relative positions as SyncTeX.
  comparisonAnchor() {
    const index = this.index()
    const sheet = this.sheets[index]
    if (!sheet) return
    const y =
      (this.viewport.scrollTop + this.viewport.clientHeight * 0.35 - sheet.top) / sheet.scale
    return { page: index + 1, y, zoom: this.zoom }
  }

  followComparison(page: number, y: number, zoom?: number) {
    if (zoom !== this.zoom) this.setZoom(zoom)
    const sheet = this.sheets[page - 1]
    if (!sheet) return
    this.viewport.scrollTop = sheet.top + y * sheet.scale - this.viewport.clientHeight * 0.35
    this.refresh()
  }

  reveal(page: number, x: number, y: number) {
    const sheet = this.sheets[page - 1]
    if (!sheet) return
    this.show()
    this.stack.querySelector('.ls-pdf-marker')?.remove()
    const marker = element('div', 'marker')
    const bounds = sheet.page.getViewport({ scale: 1 })
    marker.style.left = Math.min(95, (100 * x) / bounds.width) + '%'
    marker.style.top = (100 * y) / bounds.height + '%'
    sheet.node.append(marker)
    const { clientWidth, clientHeight } = this.viewport
    this.viewport.scrollTop = sheet.top + y * sheet.scale - clientHeight * 0.35
    if (this.viewport.scrollWidth > clientWidth)
      this.viewport.scrollLeft = gap + x * sheet.scale - clientWidth / 2
    this.refresh()
    setTimeout(() => marker.remove(), 1800)
  }

  failed(message: string, file?: string, line?: number,
    packageResponse?: { label: string; invoke: () => void } | null) {
    this.invalidate()
    this.state('error', this.active ? 'Last good PDF' : 'Build failed')
    if (file && line) {
      const jump = tool('Go to source', '', () => this.callbacks.jumpToDiagnostic(file, line))
      jump.textContent = file.split(/[\\/]/).pop() + ':' + line
      jump.title = file + ':' + line
      this.notice.append(jump)
    }
    const detail = element('span', 'message', message)
    detail.title = message
    this.notice.append(detail)
    if (packageResponse) {
      const retry = tool(packageResponse.label, '', packageResponse.invoke)
      retry.textContent = packageResponse.label
      this.notice.append(retry)
    } else if (packageResponse !== null && this.callbacks.reviewError) {
      const review = tool('Try a local repair', '', () => this.callbacks.reviewError?.())
      review.textContent = 'Try fix'
      this.notice.append(review)
    }
  }

  clear() {
    this.invalidate()
    this.sheets.forEach(release)
    this.sheets = []
    this.stack.replaceChildren()
    void this.active?.destroy().catch(() => {})
    this.active = undefined
    this.displayedLabel = ''
    this.zoom = undefined
    this.state('empty', '')
    this.refresh()
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.observer.disconnect()
    this.clear()
    this.worker.destroy()
    this.port.terminate()
    this.root.remove()
  }
}
