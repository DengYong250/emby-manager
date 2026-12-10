import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ApiError, api, type ProfileAvatar } from '../api'
import { ConsoleShell } from '../components/ConsoleShell'

export default function AdminLayout() {
  const nav = useNavigate()
  const [profile, setProfile] = useState<{ username: string; avatar?: ProfileAvatar | null } | null>(null)
  const [embyOn, setEmbyOn] = useState(true)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void api<{ username: string; emby: boolean; avatar?: ProfileAvatar | null }>('/api/admin/me', { signal })
      .then((data) => {
        if (signal.aborted) return
        setProfile(data)
        setEmbyOn(Boolean(data.emby))
      })
      .catch((error) => {
        if (!signal.aborted && error instanceof ApiError && error.status === 401) nav('/login', { replace: true })
      })
    return () => controller.abort()
  }, [])

  async function logout() {
    await api('/api/admin/logout', { method: 'POST' }).catch(() => undefined)
    nav('/login', { replace: true })
  }

  return <ConsoleShell role="admin" name={profile?.username || ''} avatar={profile ? profile.avatar ?? null : undefined}
    embyOn={embyOn} onLogout={logout} onAvatarChange={(avatar) => setProfile((p) => p && { ...p, avatar })} />
}
