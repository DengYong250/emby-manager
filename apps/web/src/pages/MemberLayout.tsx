import { Fragment, useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { api } from "../api";
import { Icon } from "../components/Icon";
import { ThemeToggle } from "../components/ThemeToggle";

const NAV = [
  { to: "/overview", label: "概览", icon: "overview", end: true, group: "内容" },
  { to: "/library", label: "片库", icon: "library", group: "内容" },
  { to: "/history", label: "观影记录", icon: "plays", group: "内容" },
  { to: "/wanted", label: "求片", icon: "requests", group: "互动" },
];

const TITLES: Record<string, string> = {
  "/overview": "概览",
  "/library": "片库",
  "/history": "观影记录",
  "/wanted": "求片",
};

export default function MemberLayout() {
  const nav = useNavigate();
  const location = useLocation();
  const [me, setMe] = useState<{ name: string } | null>(null);
  const [embyOn, setEmbyOn] = useState(true);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    void api<{ loggedIn: boolean; name: string }>("/api/me")
      .then((d) => {
        if (!d.loggedIn) {
          nav("/login", { replace: true })
          return
        }
        setMe(d)
      })
      .catch(() => undefined);
    void api<{ emby: boolean }>("/api/health").then((h) => setEmbyOn(Boolean(h.emby))).catch(() => undefined);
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

  const title = TITLES[location.pathname] ?? "成员中心";

  return (
    <div className={"shell" + (open ? " nav-open" : "")}>
      <aside className="side">
        <div className="side-brand">
          <span className="brand-mark">EM</span>
          <div>
            <div className="brand-name">成员中心</div>
            <div className="brand-sub">Emby Member</div>
          </div>
        </div>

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
            <span className="avatar">{me?.name?.slice(0, 1).toUpperCase() || "M"}</span>
            <div className="side-account-main">
              <div className="side-account-name">{me?.name || "成员"}</div>
              <div className="side-account-role">Member</div>
            </div>
            <button
              type="button"
              className="icon-btn"
              title="退出登录"
              aria-label="退出登录"
              onClick={async () => {
                await api("/api/logout", { method: "POST" }).catch(() => undefined);
                nav("/login", { replace: true });
              }}
            >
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
              aria-label="打开菜单"
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
            >
              <Icon name="menu" />
            </button>
            <span className="crumb">成员中心</span>
            <span className="crumb-sep">/</span>
            <span className="topbar-title">{title}</span>
          </div>
          <div className="topbar-right">
            <ThemeToggle />
            <NavLink to="/wanted" className="btn btn-ghost btn-sm">
              去求片
            </NavLink>
          </div>
        </header>

        <main className="content">
          <div className="content-inner">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
