import { Fragment, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { ApiError, api } from "../api";
import { Icon } from "../components/Icon";
import { ThemeToggle } from "../components/ThemeToggle";

const NAV = [
  { to: "/admin", label: "请求总览", icon: "overview", end: true, group: "内容" },
  { to: "/admin/media", label: "片库", icon: "library", group: "内容" },
  { to: "/admin/playback", label: "播放记录", icon: "plays", group: "内容" },
  { to: "/admin/requests", label: "求片管理", icon: "requests", group: "内容" },
  { to: "/admin/invites", label: "邀请码", icon: "invites", group: "运营" },
  { to: "/admin/members", label: "用户", icon: "users", group: "运营" },
  { to: "/admin/settings", label: "设置", icon: "settings", group: "系统" },
];

const TITLES: Record<string, string> = {
  "/admin": "请求总览",
  "/admin/media": "片库",
  "/admin/playback": "播放记录",
  "/admin/requests": "求片管理",
  "/admin/invites": "邀请码",
  "/admin/members": "用户",
  "/admin/settings": "设置",
};

export default function AdminLayout() {
  const nav = useNavigate();
  const location = useLocation();
  const [admin, setAdmin] = useState("");
  const [embyOn, setEmbyOn] = useState(true);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const menuToggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    void api<{ username: string; emby: boolean }>("/api/admin/me")
      .then((d) => {
        setAdmin(d.username);
        setEmbyOn(Boolean(d.emby));
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) nav("/login", { replace: true });
      });
  }, []);

  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open]);

  const title = TITLES[location.pathname] ?? "控制台";
  async function logout() {
    await api("/api/admin/logout", { method: "POST" }).catch(() => undefined);
    nav("/login", { replace: true });
  }

  return (
    <div className={"shell" + (open ? " nav-open" : "")}>
      <aside className="side" onDragStart={(event) => event.preventDefault()}>
        <Link to="/admin" className="side-brand side-brand-link" onClick={() => {
          if (!open) return;
          setOpen(false);
          menuToggle.current?.focus();
        }}>
          <span className="brand-mark console-mark" aria-hidden="true" />
          <span className="brand-name">Emby Console</span>
        </Link>

        <nav className="side-nav">
          {NAV.map(({ to, label, icon, end, group }, i) => (
            <Fragment key={to}>
              {(i === 0 || NAV[i - 1].group !== group) && (
                <div className="side-group">{group}</div>
              )}
              <NavLink
                to={to}
                end={end}
                className={({ isActive }) => "side-link" + (isActive ? " active" : "")}
              >
                <Icon name={icon} />
                <span>{label}</span>
              </NavLink>
            </Fragment>
          ))}
        </nav>

        <div className="side-foot">
          <div className="side-status">
            <span className={`status ${embyOn ? "online" : "offline"}`}>
              <span className="led" />
              Emby {embyOn ? "在线" : "未配置"}
            </span>
          </div>
          <div className="side-account">
            <span className="avatar">{admin.slice(0, 1).toUpperCase() || "A"}</span>
            <div className="side-account-main">
              <div className="side-account-name">{admin || "管理员"}</div>
              <div className="side-account-role">Console admin</div>
            </div>
            <button type="button" className="icon-btn" title="退出登录" aria-label="退出登录" onClick={logout}>
              <Icon name="logout" size={15} />
            </button>
          </div>
        </div>
      </aside>

      {open && <button type="button" className="nav-scrim" aria-label="关闭菜单" onClick={() => setOpen(false)} />}

      <div className="main">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="nav-toggle"
              ref={menuToggle}
              aria-label={open ? "关闭菜单" : "打开菜单"}
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
            >
              <Icon name="menu" />
            </button>
            <nav className="topbar-crumbs" aria-label="当前位置">
              <Link to="/admin" className="crumb">Emby Console</Link>
              <span className="crumb-sep" aria-hidden="true">/</span>
              <span className="topbar-title" aria-current="page">{title}</span>
            </nav>
          </div>
          <div className="topbar-right">
            <ThemeToggle />
          </div>
        </header>

        <main className="content">
          <div className="content-inner">
            {error && <div className="alert alert-error">{error}</div>}
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
