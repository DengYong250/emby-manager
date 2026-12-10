import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from 'react'
import { AVATAR_COLLECTIONS } from '../../../server/src/avatar-presets'
import { api, ApiError, type ProfileAvatar } from '../api'
import { Avatar } from './Avatar'
import { Icon } from './Icon'

const AVATAR_SIZE = 256
const MAX_FILE_BYTES = 5 * 1024 * 1024
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp']

type Draft = { avatar: ProfileAvatar | null; pixels?: ArrayBuffer }

async function prepareImage(file: File): Promise<Draft> {
  const image = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = AVATAR_SIZE
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas unavailable')
    const size = Math.min(image.width, image.height)
    ctx.drawImage(image, (image.width - size) / 2, (image.height - size) / 2, size, size, 0, 0, AVATAR_SIZE, AVATAR_SIZE)
    return {
      avatar: { src: canvas.toDataURL('image/png'), preset: null },
      pixels: new Uint8Array(ctx.getImageData(0, 0, AVATAR_SIZE, AVATAR_SIZE).data).buffer,
    }
  } finally {
    image.close()
  }
}

export function AvatarPicker({ name, avatar, onClose, onSave }: {
  name: string
  avatar: ProfileAvatar | null
  onClose: () => void
  onSave: (avatar: ProfileAvatar | null) => void
}) {
  const id = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const packTabs = useRef<(HTMLButtonElement | null)[]>([])
  const [packIndex, setPackIndex] = useState(() => Math.max(0,
    AVATAR_COLLECTIONS.findIndex(({ options }) => options.some(([preset]) => preset === avatar?.preset)),
  ))
  const pack = AVATAR_COLLECTIONS[packIndex]
  const [draft, setDraft] = useState<Draft>({ avatar })
  const [phase, setPhase] = useState<'reading' | 'saving' | null>(null)
  const [error, setError] = useState('')
  const busy = phase !== null
  const dirty = draft.avatar?.src !== avatar?.src

  useEffect(() => {
    const el = dialog.current
    el?.showModal()
    return () => { el?.close() }
  }, [])

  function navigatePacks(event: KeyboardEvent<HTMLButtonElement>) {
    const count = AVATAR_COLLECTIONS.length
    let next: number
    switch (event.key) {
      case 'ArrowLeft': next = (packIndex + count - 1) % count; break
      case 'ArrowRight': next = (packIndex + 1) % count; break
      case 'Home': next = 0; break
      case 'End': next = count - 1; break
      default: return
    }
    event.preventDefault()
    setPackIndex(next)
    packTabs.current[next]?.focus()
  }

  function choose(next: ProfileAvatar | null) {
    setDraft({ avatar: next })
    setError('')
  }

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file || busy) return
    setError('')
    if (!IMAGE_TYPES.includes(file.type)) return setError('请选择 JPG、PNG 或 WebP 图片。')
    if (file.size > MAX_FILE_BYTES) return setError('图片不能超过 5 MB，请缩小后重试。')
    setPhase('reading')
    try {
      setDraft(await prepareImage(file))
    } catch {
      setError('无法读取这张图片，请换一张重试。')
    } finally {
      setPhase(null)
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!dirty || busy) return
    setError('')
    setPhase('saving')
    try {
      const { avatar: saved } = await api<{ avatar: ProfileAvatar | null }>('/api/me/avatar', draft.pixels ? {
        method: 'PUT', body: draft.pixels, headers: { 'Content-Type': 'application/octet-stream' },
      } : { method: 'PUT', body: JSON.stringify({ preset: draft.avatar?.preset ?? null }) })
      dialog.current?.close()
      onSave(saved)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '头像未保存，请重试。')
      setPhase(null)
    }
  }

  function cancel() {
    dialog.current?.close()
    onClose()
  }

  return (
    <dialog ref={dialog} className="modal avatar-picker" aria-labelledby={id + '-title'} aria-describedby={id + '-scope'}
      onCancel={(event) => { event.preventDefault(); if (!busy) cancel() }}>
      <form onSubmit={save}>
        <h2 id={id + '-title'}>更换头像</h2>
        <div className="avatar-preview">
          <Avatar name={name} avatar={draft.avatar} tinted={false} className="avatar-preview-image" />
          <div className="avatar-preview-copy">
            <strong title={name}>{name}</strong>
            <p id={id + '-scope'}>仅在面板内显示</p>
          </div>
        </div>
        <div className="avatar-presets-heading">
          <h3 id={id + '-presets'}>预设头像</h3>
          {pack.source && <a className="avatar-credit" href={pack.source} target="_blank" rel="noreferrer"
            title={pack.credit} aria-label={`图源与许可：${pack.credit}`}>图源与许可</a>}
        </div>
        <div className="avatar-pack-tabs" role="tablist" aria-labelledby={id + '-presets'}>
          {AVATAR_COLLECTIONS.map(({ id: packId, label }, index) => (
            <button key={packId} id={`${id}-tab-${packId}`} ref={(el) => { packTabs.current[index] = el }}
              type="button" role="tab" className="avatar-pack-tab" aria-selected={index === packIndex}
              aria-controls={`${id}-panel-${packId}`} tabIndex={index === packIndex ? 0 : -1} disabled={busy}
              onClick={() => setPackIndex(index)} onKeyDown={navigatePacks}>{label}</button>
          ))}
        </div>
        {AVATAR_COLLECTIONS.map(({ id: packId, options }, index) => (
          <div key={packId} id={`${id}-panel-${packId}`} role="tabpanel" aria-labelledby={`${id}-tab-${packId}`}
            hidden={index !== packIndex}>
            {index === packIndex && <div className="avatar-presets">
              {options.map(([preset, label]) => {
                const option = { src: `/avatars/${preset}.svg`, preset }
                const selected = draft.avatar?.preset === preset
                return (
                  <button key={preset} type="button" className="avatar-preset" aria-pressed={selected} disabled={busy}
                    onClick={() => choose(option)}>
                    <Avatar name={label} avatar={option} />
                    <span>{label}</span>
                    {selected && <Icon name="check" size={15} className="avatar-preset-check" />}
                  </button>
                )
              })}
            </div>}
          </div>
        ))}
        <div className="avatar-upload">
          <input ref={fileInput} type="file" accept={IMAGE_TYPES.join(',')} onChange={upload} hidden disabled={busy} />
          <div className="avatar-upload-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => fileInput.current?.click()} disabled={busy}
              aria-describedby={id + '-formats'}>{phase === 'reading' ? '读取图片中…' : '上传图片'}</button>
            <button type="button" className="avatar-reset" onClick={() => choose(null)} disabled={busy || !draft.avatar}>恢复首字头像</button>
          </div>
          <p id={id + '-formats'}>JPG、PNG 或 WebP，最大 5 MB。</p>
        </div>
        {error && <p className="alert alert-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={cancel} disabled={busy} autoFocus>取消</button>
          <button type="submit" className="btn btn-primary" disabled={!dirty || busy}>{phase === 'saving' ? '保存中…' : '保存头像'}</button>
        </div>
      </form>
    </dialog>
  )
}
