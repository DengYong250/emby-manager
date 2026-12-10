import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { api, ApiError } from '../api'
import { Icon } from './Icon'
import { isSeries, type HistoryItem } from './PlaybackHistory'

type Scope = 'item' | 'season' | 'series'
type Operation = { action: 'mark'; scope: Scope; status: HistoryItem['status'] } | { action: 'delete'; scope: Scope }
type RunAction = (item: HistoryItem, operation: Operation) => Promise<void>

function seasonLabel(season: number | null) {
  return season === 0 ? '特别篇' : season == null ? '本季' : `第 ${season} 季`
}

export function useHistoryActions(endpoint: string, refresh: () => void) {
  const inFlight = useRef(false)
  const [pending, setPending] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  function clearFeedback() { setError(''); setNotice('') }

  const run: RunAction = async (item, operation) => {
    if (inFlight.current || !Number.isSafeInteger(item.recordId) || item.recordId <= 0) return
    const person = item.user ? `「${item.user}」的` : ''
    const detail = operation.scope === 'series' ? '整部剧' : operation.scope === 'season' ? seasonLabel(item.season) : item.episode || ''
    const target = `${person}《${item.title}》${detail ? ' ' + detail : ''}`
    if (operation.action === 'delete') {
      if (!window.confirm(`删除${target}的播放记录？\n\n只删除面板中的记录和完播标记，不会删除 Emby 媒体文件。此操作无法撤销。`)) return
    } else if (operation.scope !== 'item') {
      if (!window.confirm(`将${target}的已有播放记录标记为完成？\n\n这只更新面板内的状态。`)) return
    }
    inFlight.current = true
    setPending(item.recordId)
    clearFeedback()
    try {
      const result = await api<{ affected: number }>(endpoint, {
        method: 'POST', body: JSON.stringify({ recordId: item.recordId, ...operation }),
      })
      setNotice(operation.action === 'delete' ? `已删除 ${result.affected} 条播放记录。` : `已更新 ${result.affected} 条记录的完播状态。`)
      refresh()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '操作失败，请重试。')
    } finally {
      inFlight.current = false
      setPending(null)
    }
  }
  return { pending, error, notice, clearFeedback, run }
}

export function HistoryActions({ item, busy, pending, onAction }: {
  item: HistoryItem
  busy: boolean
  pending: boolean
  onAction: RunAction
}) {
  const tv = isSeries(item)
  const done = item.status === 'done'
  const disabled = busy || !Number.isSafeInteger(item.recordId) || item.recordId <= 0
  const menuId = useId()
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)

  function close(restoreFocus = false) {
    setOpen(false)
    if (restoreFocus) button.current?.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    const popup = menu.current
    const toggle = button.current
    if (!open || !popup || !toggle) return
    popup.showPopover?.()
    function position() {
      if (!popup || !toggle) return
      const rect = toggle.getBoundingClientRect()
      const vh = window.innerHeight
      const vw = document.documentElement.clientWidth
      if (rect.bottom <= 0 || rect.top >= vh) { setOpen(false); return }
      const y = rect.bottom + 6 + popup.offsetHeight <= vh - 8 ? rect.bottom + 6 : rect.top - 6 - popup.offsetHeight
      popup.style.top = `${Math.max(8, Math.min(y, vh - popup.offsetHeight - 8))}px`
      popup.style.left = `${Math.max(8, Math.min(rect.right - popup.offsetWidth, vw - popup.offsetWidth - 8))}px`
    }
    position()
    popup.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    function outside(e: PointerEvent) {
      if (e.target instanceof Node && !popup?.contains(e.target) && !toggle?.contains(e.target)) setOpen(false)
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') { e.preventDefault(); close(true) }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
      popup.hidePopover?.()
    }
  }, [open])

  useEffect(() => { if (disabled) setOpen(false) }, [disabled])

  const isEpisode = item.type === 'Episode' || Boolean(item.episode)
  const season = seasonLabel(item.season)
  const scopes: Array<{ scope: Scope; mark: string; remove: string; icon: string; available: boolean }> = [
    { scope: 'item', mark: '标记本集完成', remove: '删除本集记录', icon: 'circleCheck', available: isEpisode },
    { scope: 'season', mark: `标记${season}完成`, remove: `删除${season}`, icon: 'stack', available: item.canGroupSeries && item.season != null },
    { scope: 'series', mark: '标记整部剧完成', remove: '删除整部剧记录', icon: 'sparkles', available: item.canGroupSeries },
  ]

  function run(operation: Operation) {
    if (disabled) return
    if (open) close(true)
    void onAction(item, operation)
  }

  return (
    <div className="record-action-stack" aria-busy={pending}>
      <button className="record-button record-mark" type="button" disabled={disabled}
        onClick={() => run({ action: 'mark', scope: 'item', status: done ? 'watching' : 'done' })}>
        <Icon name={done ? 'refresh' : 'circleCheck'} size={14} />{pending ? '处理中…' : done ? '标记未播完' : tv ? '标为完成' : '标记完成'}
      </button>
      <div className="record-secondary-actions">
        <button className="record-button record-delete" type="button" disabled={disabled} onClick={() => run({ action: 'delete', scope: 'item' })}>
          <Icon name="trash" size={14} />删除
        </button>
        {tv && <button className="record-button record-more" type="button" ref={button} disabled={disabled} title="更多选项"
          aria-label="更多选项" aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={() => setOpen((v) => !v)}>
          <Icon name="more" size={16} />
        </button>}
      </div>
      {open && <div className="record-menu" ref={menu} id={menuId} popover="manual" aria-label="剧集操作"
        role="group" onBlur={(e) => {
          if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== button.current) close()
        }}>
        <div className="record-menu-section" role="group" aria-label="标记完播状态">
          <p>标记完播状态</p>
          {scopes.map(({ scope, mark, icon, available }) => <button type="button" key={scope}
            title={available ? undefined : '缺少剧集或季信息'} disabled={!available || disabled}
            onClick={() => run({ action: 'mark', scope, status: 'done' })}>
            <Icon name={icon} size={16} />{mark}
          </button>)}
        </div>
        <div className="record-menu-section record-menu-danger" role="group" aria-label="删除播放记录">
          <p>删除播放记录</p>
          {scopes.map(({ scope, remove, available }) => <button type="button" key={scope}
            title={available ? undefined : '缺少剧集或季信息'} disabled={!available || disabled}
            onClick={() => run({ action: 'delete', scope })}>
            <Icon name="trash" size={16} />{remove}
          </button>)}
        </div>
      </div>}
    </div>
  )
}
