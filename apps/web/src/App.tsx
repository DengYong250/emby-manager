import { useEffect } from 'react'
import { Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom'
import { api } from './api'
import Join from './pages/Join'
import AdminLayout from './pages/AdminLayout'
import Dashboard from './pages/Dashboard'
import Library from './pages/Library'
import Invites from './pages/Invites'
import Users from './pages/Users'
import Plays from './pages/Plays'
import Login from './pages/Login'
import MemberLayout from './pages/MemberLayout'
import Me from './pages/Me'
import MeRequests from './pages/MeRequests'
import Requests from './pages/Requests'
import Settings from './pages/Settings'
import Setup from './pages/Setup'

export default function App() {
  return (
    <Routes>
      <Route path="/sign-up" element={<Join />} />
      <Route path="/sign-up/:code" element={<Join />} />
      <Route path="/join" element={<JoinRedirect />} />
      <Route path="/join/:code" element={<JoinRedirect />} />
      <Route path="/setup" element={<Setup />} />
      <Route path="/login" element={<Login />} />
      <Route path="/admin/login" element={<Navigate to="/login" replace />} />

      {/* 旧路径兼容 */}
      <Route path="/me" element={<Navigate to="/history" replace />} />
      <Route path="/requests" element={<Navigate to="/wanted" replace />} />

      <Route path="/" element={<MemberLayout />}>
        <Route index element={<RootRedirect />} />
        <Route path="overview" element={<Dashboard base="/api" member />} />
        <Route path="library" element={<Library base="/api" />} />
        <Route path="history" element={<Me />} />
        <Route path="wanted" element={<MeRequests />} />
      </Route>

      <Route path="/admin" element={<AdminLayout />}>
        <Route index element={<Dashboard />} />
        <Route path="media" element={<Library />} />
        <Route path="playback" element={<Plays />} />
        <Route path="requests" element={<Requests />} />
        <Route path="invites" element={<Invites />} />
        <Route path="members" element={<Users />} />
        <Route path="settings" element={<Settings />} />
        <Route path="library" element={<Navigate to="/admin/media" replace />} />
        <Route path="plays" element={<Navigate to="/admin/playback" replace />} />
        <Route path="users" element={<Navigate to="/admin/members" replace />} />
      </Route>

      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  )
}

/** 旧注册路径 /join 兼容，保留邀请码 */
function JoinRedirect() {
  const { code } = useParams()
  return <Navigate to={'/sign-up' + (code ? '/' + code : '')} replace />
}

/** 根路径：未登录进登录页，已登录按角色进各自首页 */
function RootRedirect() {
  const nav = useNavigate()
  useEffect(() => {
    let alive = true
    api<{ loggedIn?: boolean; role?: string }>('/api/me')
      .then((r) => {
        if (!alive) return
        if (!r.loggedIn) nav('/login', { replace: true })
        else if (r.role === 'admin') nav('/admin', { replace: true })
        else nav('/overview', { replace: true })
      })
      .catch(() => {
        if (alive) nav('/login', { replace: true })
      })
    return () => {
      alive = false
    }
  }, [nav])
  return (
    <div className="route-loading" role="status" aria-live="polite">
      正在进入…
    </div>
  )
}
