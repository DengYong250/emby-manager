import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { api, type ProfileAvatar } from '../api'
import { announceSessionChange, openSessionChannel, PageDataCache, PageDataContext } from '../pageData'
import { Avatar } from './Avatar'
import { AvatarPicker } from './AvatarPicker'
import { Icon } from './Icon'
import { MobileNav } from './MobileNav'
import { ThemeToggle } from './ThemeToggle'

type Role = 'member' | 'admin'
type ConsoleLink = { to: string; label: string; icon: string; end?: boolean }

const COMMON_LINKS: readonly (Omit<ConsoleLink, 'to'> & Record<Role, string>)[] = [
  { member: '/overview', admin: '/admin', label: '仪表盘', icon: 'dashboard', end: true },
  { member: '/library', admin: '/admin/media', label: '片库', icon: 'navFilm' },
  { member: '/history', admin: '/admin/playback', label: '观影记录', icon: 'navHistory' },
  { member: '/wanted', admin: '/admin/requests', label: '求片', icon: 'navSearch' },
]

function commonLinks(role: Role): ConsoleLink[] {
  return COMMON_LINKS.map(({ member, admin, ...link }) => ({ ...link, to: role === 'admin' ? admin : member }))
}

const NAV = { member: commonLinks('member'), admin: commonLinks('admin') }
const ADMIN_GROUPS: readonly { id: string; label: string; links: readonly ConsoleLink[] }[] = [
  { id: 'content', label: '内容管理', links: NAV.admin },
  { id: 'members', label: '成员管理', links: [
    { to: '/admin/invites', label: '邀请码', icon: 'invites' },
    { to: '/admin/members', label: '用户', icon: 'users' },
  ] },
  { id: 'system', label: '系统', links: [
    { to: '/admin/settings', label: '设置', icon: 'settings' },
  ] },
]
const ADMIN_SIDEBAR = ADMIN_GROUPS.flatMap(({ links }) => links)

export function ConsoleShell({ role, name, avatar, embyOn, onAvatarChange }: {
  role: Role
  name: string
  avatar: ProfileAvatar | null | undefined
  embyOn: boolean
  onAvatarChange: (avatar: ProfileAvatar | null) => void
}) {
  const nav = useNavigate()
  const { pathname } = useLocation()
  const [cache] = useState(() => new PageDataCache(() => nav('/login', { replace: true })))
  const [open, setOpen] = useState(false)
  const [editingAvatar, setEditingAvatar] = useState(false)
  const [avatarSaved, setAvatarSaved] = useState(false)
  const menuBrand = useRef<HTMLAnchorElement>(null)
  const menuOpener = useRef<HTMLButtonElement | null>(null)
  const isAdmin = role === 'admin'
  const accountName = name || (isAdmin ? '管理员' : '成员')
  const common = NAV[role]
  const links = isAdmin ? ADMIN_SIDEBAR : common
  const home = common[0].to
  const menuId = `${role}-menu`
  const page = links.find(({ to }) => to === pathname.replace(/\/+$/, ''))
  const title = page?.to === '/admin/requests' ? '求片管理' : page?.label

  useLayoutEffect(() => {
    cache.open()
    return () => cache.close()
  }, [cache])

  useEffect(() => {
    const channel = openSessionChannel()
    if (!channel) return
    channel.onmessage = () => {
      cache.close()
      nav('/', { replace: true })
    }
    return () => channel.close()
  }, [cache, nav])

  async function logout() {
    cache.close()
    try {
      await api(isAdmin ? '/api/admin/logout' : '/api/logout', { method: 'POST' })
      announceSessionChange()
    } catch { /* Still leave the console if the connection has dropped. */ }
    nav('/login', { replace: true })
  }

  const closeMenu = useCallback(() => {
    setOpen(false)
    menuOpener.current?.focus({ preventScroll: true })
  }, [])

  function toggleMenu(opener: HTMLButtonElement) {
    if (open) closeMenu()
    else {
      menuOpener.current = opener
      setOpen(true)
    }
  }

  useEffect(() => { setOpen(false) }, [pathname])

  useEffect(() => {
    if (!open) return
    const brand = menuBrand.current
    let frame = 0
    function focusDrawer() {
      if (!brand?.isConnected) return
      if (getComputedStyle(brand).visibility === 'visible') brand.focus({ preventScroll: true })
      else frame = requestAnimationFrame(focusDrawer)
    }
    focusDrawer()
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') closeMenu()
    }
    const drawerViewport = window.matchMedia('(max-width: 1024px)')
    function onViewport(event: MediaQueryListEvent) {
      if (!event.matches) setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    drawerViewport.addEventListener('change', onViewport)
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', onKey)
      drawerViewport.removeEventListener('change', onViewport)
      document.body.style.overflow = previousOverflow
    }
  }, [open, closeMenu])

  function followLink() {
    if (open) closeMenu()
  }

  function openAvatarPicker() {
    if (open) closeMenu()
    setAvatarSaved(false)
    setEditingAvatar(true)
  }

  function renderLinks(items: readonly ConsoleLink[]) {
    return items.map(({ to, label, icon, end }) => (
      <NavLink key={to} to={to} end={end} onClick={followLink}
        className={({ isActive }) => 'side-link' + (isActive ? ' active' : '')}>
        <Icon name={icon} />
        <span>{label}</span>
      </NavLink>
    ))
  }

  return (
    <div className={'shell' + (open ? ' nav-open' : '')}>
      <aside className="side" id={menuId} onDragStart={(event) => event.preventDefault()}>
        <Link to={home} className="side-brand side-brand-link" ref={menuBrand} onClick={followLink}>
          <span className="brand-mark console-mark" aria-hidden="true" />
          <span className="brand-name">Emby Console</span>
        </Link>
        <nav className={isAdmin ? 'side-nav side-nav-grouped' : 'side-nav'} aria-label="侧边导航">
          {isAdmin ? ADMIN_GROUPS.map(({ id, label, links }) => {
            const labelId = `${menuId}-${id}`
            return (
              <div className="side-nav-group" key={id} role="group" aria-labelledby={labelId}>
                <span className="side-nav-label" id={labelId}>{label}</span>
                {renderLinks(links)}
              </div>
            )
          }) : renderLinks(common)}
        </nav>
        <div className="side-foot">
          <div className="side-status">
            <span className={`status ${embyOn ? 'online' : 'offline'}`}>
              <span className="led" />
              Emby {embyOn ? '在线' : '未配置'}
            </span>
          </div>
          <div className="side-account">
            <button className="side-profile" type="button" aria-haspopup="dialog" aria-label="更换头像"
              aria-describedby={`${menuId}-account`} disabled={avatar === undefined} onClick={openAvatarPicker}>
              <Avatar name={name} avatar={avatar} tinted={false} fallback={isAdmin ? 'A' : 'M'} />
              <span className="side-account-main">
                <span className="side-account-name" id={`${menuId}-account`}>{accountName}</span>
                {avatar === undefined
                  ? <span className="side-account-role">{isAdmin ? 'Console admin' : 'Member'}</span>
                  : <span className="side-profile-action">更换头像</span>}
              </span>
            </button>
            <button type="button" className="icon-btn" title="退出登录" aria-label="退出登录" onClick={logout}>
              <Icon name="logout" size={15} />
            </button>
          </div>
        </div>
      </aside>

      {open && <button type="button" className="nav-scrim" aria-label="关闭菜单" onClick={closeMenu} />}

      <div className="main">
        <header className="topbar">
          <div className="topbar-left">
            <button type="button" className="nav-toggle" aria-label={open ? '关闭菜单' : '打开菜单'}
              aria-controls={menuId} aria-expanded={open} onClick={(event) => toggleMenu(event.currentTarget)}>
              <Icon name="menu" />
            </button>
            <nav className="topbar-crumbs" aria-label="当前位置">
              <Link to={home} className="crumb">Emby Console</Link>
              {title && <>
                <span className="crumb-sep" aria-hidden="true">/</span>
                <span className="topbar-title" aria-current="page">{title}</span>
              </>}
            </nav>
          </div>
          <div className="topbar-right">
            <ThemeToggle />
            {!isAdmin && <Link to="/wanted" className="btn btn-ghost btn-sm">去求片</Link>}
          </div>
        </header>
        <main className="content"><div className="content-inner">
          <PageDataContext.Provider value={cache}><Outlet context={avatar} /></PageDataContext.Provider>
        </div></main>
      </div>
      <MobileNav items={common} open={open} menuId={menuId} onMore={toggleMenu} />
      <span className="avatar-status" role="status">{avatarSaved ? '头像已保存' : ''}</span>
      {editingAvatar && avatar !== undefined && <AvatarPicker name={accountName} avatar={avatar}
        onClose={() => setEditingAvatar(false)}
        onSave={(next) => { onAvatarChange(next); setEditingAvatar(false); setAvatarSaved(true) }} />}
    </div>
  )
}
