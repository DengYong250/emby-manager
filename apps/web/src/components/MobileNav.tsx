import { NavLink } from "react-router-dom";
import { Icon } from "./Icon";

type MobileNavItem = { to: string; label: string; icon: string; end?: boolean };

export function MobileNav({ items, open, menuId, onMore }: {
  items: readonly MobileNavItem[];
  open: boolean;
  menuId: string;
  onMore: (opener: HTMLButtonElement) => void;
}) {
  return (
    <nav className="mobile-nav" aria-label="常用导航">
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
