import { useEffect, useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { api, type ProfileAvatar } from '../api'
import { ConsoleShell } from '../components/ConsoleShell'

export default function MemberLayout() {
  const nav = useNavigate()
  const { pathname } = useLocation()
  const [profile, setProfile] = useState<{ name: string; role?: 'admin' | 'member'; avatar?: ProfileAvatar | null } | null>(null)
  const [embyOn, setEmbyOn] = useState(true)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void api<{ loggedIn: boolean; name: string; role?: 'admin' | 'member'; avatar?: ProfileAvatar | null }>('/api/me', { signal })
      .then((data) => {
        if (signal.aborted) return
        if (!data.loggedIn) nav('/login', { replace: true })
        else setProfile(data)
      })
      .catch(() => undefined)
    void api<{ emby: boolean }>('/api/health', { signal })
      .then((data) => { if (!signal.aborted) setEmbyOn(Boolean(data.emby)) })
      .catch(() => undefined)
    return () => controller.abort()
  }, [])

  // The shared identity check also handles admin visits to the member-only views.
  const path = pathname.toLowerCase().replace(/\/+$/, '')
  if (profile?.role === 'admin') {
    if (path === '/history') return <Navigate to="/admin" replace />
    if (path === '/wanted') return <Navigate to="/admin/requests" replace />
  }

  return <ConsoleShell role="member" name={profile?.name || ''} avatar={profile ? profile.avatar ?? null : undefined}
    embyOn={embyOn} onAvatarChange={(avatar) => setProfile((p) => p && { ...p, avatar })} />
}
