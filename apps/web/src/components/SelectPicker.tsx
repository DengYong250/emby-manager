import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Icon } from './Icon'
import './select-picker.css'

type PickerOption<T extends string> = { value: T; label: string; menuLabel?: string }
type PickerProps<T extends string> = {
  className?: string
  label: string
  value: T
  options: readonly PickerOption<T>[]
  leading?: ReactNode
  align?: 'start' | 'end'
  minMenuWidth?: number
  disabled?: boolean
  onChange: (value: T) => void
}

/** One control for both filter bars and single-value fields. */
export function SelectPicker<T extends string>({ className, label, value, options, leading, align = 'start',
  minMenuWidth = 160, disabled = false, onChange }: PickerProps<T>) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLUListElement>(null)
  const typeahead = useRef({ text: '', time: 0 })
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const unavailable = disabled || options.length === 0
  const expanded = open && !unavailable
  const selected = Math.max(0, options.findIndex((option) => option.value === value))
  const current = Math.min(active, options.length - 1)
  const caption = options[selected]?.label ?? value

  useLayoutEffect(() => {
    const popup = menu.current
    const anchor = trigger.current
    if (!expanded || !popup || !anchor) return
    // Top layer lets the same menu escape scrolling dialogs and clipped panels.
    popup.showPopover?.()
    function position(event?: Event) {
      if (!popup || !anchor || event?.target === popup) return
      const rect = anchor.getBoundingClientRect()
      const viewport = window.visualViewport
      const left = viewport?.offsetLeft ?? 0
      const top = viewport?.offsetTop ?? 0
      const width = Math.min(viewport?.width ?? Infinity, document.documentElement.clientWidth)
      const height = viewport?.height ?? window.innerHeight
      const right = left + width
      const bottom = top + height
      const edge = 8
      const gap = 6
      if (rect.bottom <= top || rect.top >= bottom || rect.width === 0) { setOpen(false); return }
      const maxWidth = Math.min(Math.max(rect.width, 260), width - 2 * edge)
      popup.style.maxWidth = `${maxWidth}px`
      popup.style.minWidth = `${Math.min(Math.max(rect.width, minMenuWidth), maxWidth)}px`
      const below = bottom - rect.bottom - gap - edge
      const above = rect.top - top - gap - edge
      const cap = Math.min(256, height * .48)
      const fitsBelow = below >= Math.min(cap, popup.scrollHeight + 2) || below >= above
      popup.style.maxHeight = `${Math.max(0, Math.min(cap, fitsBelow ? below : above))}px`
      const x = align === 'end' ? rect.right - popup.offsetWidth : rect.left
      const y = fitsBelow ? rect.bottom + gap : rect.top - gap - popup.offsetHeight
      popup.style.left = `${Math.max(left + edge, Math.min(x, right - popup.offsetWidth - edge))}px`
      popup.style.top = `${Math.max(top + edge, Math.min(y, bottom - popup.offsetHeight - edge))}px`
    }
    position()
    popup.focus({ preventScroll: true })
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    window.visualViewport?.addEventListener('resize', position)
    window.visualViewport?.addEventListener('scroll', position)
    return () => {
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
      window.visualViewport?.removeEventListener('resize', position)
      window.visualViewport?.removeEventListener('scroll', position)
      if (popup.hidePopover && popup.matches(':popover-open')) popup.hidePopover()
    }
  }, [expanded, align, minMenuWidth, options.length])

  useLayoutEffect(() => {
    const list = menu.current
    const option = list?.children[current]
    if (!list || !option) return
    const outer = list.getBoundingClientRect()
    const inner = option.getBoundingClientRect()
    if (inner.top < outer.top + 4) list.scrollTop -= outer.top + 4 - inner.top
    if (inner.bottom > outer.bottom - 4) list.scrollTop += inner.bottom - (outer.bottom - 4)
  }, [expanded, current])

  useEffect(() => { if (unavailable) setOpen(false) }, [unavailable])

  function show() {
    typeahead.current = { text: '', time: 0 }
    setActive(selected)
    setOpen(true)
  }

  function closeAndFocus() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }

  function choose(index: number) {
    const option = options[index]
    closeAndFocus()
    if (option && option.value !== value) onChange(option.value)
  }

  function menuKeys(event: KeyboardEvent<HTMLUListElement>) {
    if (event.key === 'Tab') { closeAndFocus(); return }
    if (event.nativeEvent.isComposing) return
    switch (event.key) {
      case 'Escape': event.stopPropagation(); closeAndFocus(); break
      case 'ArrowDown': setActive((current + 1) % options.length); break
      case 'ArrowUp': setActive((current + options.length - 1) % options.length); break
      case 'Home': setActive(0); break
      case 'End': setActive(options.length - 1); break
      case ' ':
      case 'Enter': choose(current); break
      default: {
        if (event.key.length !== 1 || event.ctrlKey || event.altKey || event.metaKey) return
        const now = performance.now()
        const key = event.key.toLocaleLowerCase()
        const prev = typeahead.current
        const text = now - prev.time < 600 && prev.text !== key ? prev.text + key : key
        typeahead.current = { text, time: now }
        for (let offset = text.length === 1 ? 1 : 0; offset <= options.length; offset++) {
          const index = (current + offset) % options.length
          if (options[index].label.toLocaleLowerCase().startsWith(text)) { setActive(index); break }
        }
      }
    }
    event.preventDefault()
  }

  return (
    <div ref={root} className={className ? `select-picker ${className}` : 'select-picker'} onBlur={(event) => {
      if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}>
      <button ref={trigger} type="button" className="select-picker-trigger" aria-label={`${label}：${caption}`}
        disabled={unavailable} aria-haspopup="listbox" aria-expanded={expanded} aria-controls={expanded ? id : undefined}
        onClick={() => { if (expanded) closeAndFocus(); else show() }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault()
          show()
        }}>
        {leading && <span className="select-picker-leading">{leading}</span>}
        <span className="select-picker-label">{caption}</span>
        <Icon name="chevronDown" className="select-picker-chevron" size={13} />
      </button>
      {expanded && (
        <ul id={id} ref={menu} className="select-picker-menu" popover="manual" role="listbox" aria-label={label}
          tabIndex={-1} aria-activedescendant={`${id}-${current}`} onKeyDown={menuKeys}>
          {options.map((option, index) => (
            <li key={option.value} id={`${id}-${index}`} className="select-picker-option" role="option"
              aria-selected={option.value === value} data-active={index === current || undefined}
              onPointerMove={(event) => { if (event.pointerType === 'mouse' && index !== current) setActive(index) }}
              onClick={() => choose(index)}>
              <span className="select-picker-label" title={option.menuLabel ?? option.label}>{option.menuLabel ?? option.label}</span>
              {option.value === value && <Icon name="check" size={14} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
