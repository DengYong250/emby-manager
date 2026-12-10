import { useState } from 'react'
import type { ProfileAvatar } from '../api'
import './avatars.css'

export function Avatar({ name, avatar, className = '', tinted = true, fallback = '?' }: {
  name?: string | null
  avatar?: ProfileAvatar | null
  className?: string
  tinted?: boolean
  fallback?: string
}) {
  const label = name?.trim() || fallback
  const chars = Array.from(label)
  const hue = chars.reduce((sum, c) => sum + c.codePointAt(0)!, 0) % 4
  const initial = chars[0]?.toUpperCase() || '?'
  return (
    <span className={`avatar${tinted ? ` hue-${hue}` : ''}${className ? ` ${className}` : ''}`} aria-hidden="true">
      {avatar ? <AvatarImage key={avatar.src} src={avatar.src} initial={initial} /> : initial}
    </span>
  )
}

function AvatarImage({ src, initial }: { src: string; initial: string }) {
  const [failed, setFailed] = useState(false)
  return failed ? initial : <img className="avatar-image" src={src} alt="" draggable={false} onError={() => setFailed(true)} />
}
