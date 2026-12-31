import React, { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
export function Picker({
  label,
  trigger,
  children,
  disabled,
  align = 'left',
  className = '',
  title,
}: {
  label: string
  trigger: React.ReactNode
  disabled?: boolean
  align?: 'left' | 'right'
  className?: string
  title?: string
  children: (done: () => void) => React.ReactNode
}) {
  const anchor = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const close = () => {
    setOpen(false)
    anchor.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (!open) return
    const node = box.current!,
      button = anchor.current!
    const place = () => {
      const r = button.getBoundingClientRect()
      if (!r.width) {
        setOpen(false)
        return
      }
      const x = align === 'left' ? r.left : r.right - node.offsetWidth
      const above = r.top - 12,
        below = innerHeight - r.bottom - 12
      const up = below < node.offsetHeight + 8 && above > below
      node.style.left = Math.max(8, Math.min(x, innerWidth - node.offsetWidth - 8)) + 'px'
      node.style.maxHeight = Math.max(72, up ? above : below) + 'px'
      node.style.top = up ? 'auto' : r.bottom + 5 + 'px'
      node.style.bottom = up ? innerHeight - r.top + 5 + 'px' : 'auto'
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(node)
    const outside = (e: Event) => {
      if (e.target instanceof Node && !node.contains(e.target) && !button.contains(e.target))
        setOpen(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        e.stopImmediatePropagation()
        close()
      }
    }
    window.addEventListener('keydown', escape, true)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    node
      .querySelector<HTMLElement>('[aria-checked=true], [aria-pressed=true]')
      ?.focus({ preventScroll: true })
    if (!node.contains(document.activeElement))
      node
        .querySelector<HTMLElement>('button:enabled,input:enabled')
        ?.focus({ preventScroll: true })
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('keydown', escape, true)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
    }
  }, [open, align])
  return (
    <>
      <button
        type="button"
        className={'quiet-trigger ' + className}
        title={title ?? label}
        aria-label={label}
        ref={anchor}
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen(!open)}
      >
        {trigger}
      </button>
      {open &&
        createPortal(
          <div
            role="dialog"
            aria-label={label}
            className="quiet-pop"
            ref={box}
            onKeyDown={(e) => {
              if (
                !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) ||
                e.target instanceof HTMLInputElement
              )
                return
              const buttons = Array.from(
                e.currentTarget.querySelectorAll<HTMLElement>('button:enabled'),
              )
              if (!buttons.length) return
              e.preventDefault()
              const pos = buttons.indexOf(document.activeElement as HTMLElement)
              const index =
                e.key === 'Home'
                  ? 0
                  : e.key === 'End'
                    ? buttons.length - 1
                    : (pos + buttons.length + (e.key === 'ArrowDown' ? 1 : -1)) % buttons.length
              buttons[index].focus()
            }}
          >
            {children(close)}
          </div>,
          document.body,
        )}
    </>
  )
}
