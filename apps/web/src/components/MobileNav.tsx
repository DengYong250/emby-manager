import { useEffect, useRef, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { Icon } from "./Icon";

type MobileNavItem = { to: string; label: string; icon: string; end?: boolean };

export function MobileNav({ items, open, menuId, onMore }: {
  items: readonly MobileNavItem[];
  open: boolean;
  menuId: string;
  onMore: (opener: HTMLButtonElement) => void;
}) {
  const { pathname } = useLocation();
  const [lifted, setLifted] = useState(false);
  const lastY = useRef(0);

  // Scrolling down tucks the bar away so the wall fills the screen; scrolling
  // back up (or reaching the top/bottom) brings it back.
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const y = window.scrollY;
      const delta = y - lastY.current;
      lastY.current = y;
      if (Math.abs(delta) < 6) return;
      const bottom = document.documentElement.scrollHeight - window.innerHeight;
      setLifted(delta > 0 && y > 96 && y < bottom - 8);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    lastY.current = window.scrollY;
    setLifted(false);
  }, [pathname]);

  return (
    <nav className={"mobile-nav" + (lifted && !open ? " mobile-nav-lifted" : "")} aria-label="常用导航">
      {items.map(({ to, label, icon, end }) => (
        <NavLink key={to} to={to} end={end}
          className={({ isActive }) => "mobile-nav-item" + (isActive ? " active" : "")}>
          <Icon name={icon} size={21} />
          <span>{label}</span>
        </NavLink>
      ))}
      <button type="button" className={"mobile-nav-item" + (open ? " active" : "")}
        aria-label="更多功能" aria-expanded={open} aria-controls={menuId} onClick={(event) => onMore(event.currentTarget)}>
        <Icon name="menu" size={21} />
        <span>更多</span>
      </button>
    </nav>
  );
}
