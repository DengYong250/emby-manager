import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, type ProfileAvatar } from '../api'
import { ConsoleShell } from '../components/ConsoleShell'

export default function MemberLayout() {
  const nav = useNavigate()
  const [profile, setProfile] = useState<{ name: string; avatar?: ProfileAvatar | null } | null>(null)
  const [embyOn, setEmbyOn] = useState(true)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void api<{ loggedIn: boolean; name: string; avatar?: ProfileAvatar | null }>('/api/me', { signal })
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

  async function logout() {
    await api('/api/logout', { method: 'POST' }).catch(() => undefined)
    nav('/login', { replace: true })
  }

  return <ConsoleShell role="member" name={profile?.name || ''} avatar={profile ? profile.avatar ?? null : undefined}
    embyOn={embyOn} onLogout={logout} onAvatarChange={(avatar) => setProfile((p) => p && { ...p, avatar })} />
}
