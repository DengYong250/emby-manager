import { useEffect, useState } from "react";
import { Icon } from "./Icon";

type Theme = "light" | "dark";

const read = (): Theme =>
  (localStorage.getItem("panel_theme") as Theme) ||
  (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");

// 跟随 EMOS Console：首帧前把主题打到 <html> 上，避免闪白/闪黑
if (!document.documentElement.dataset.themeDone) {
  document.documentElement.classList.toggle("dark", read() === "dark");
  document.documentElement.dataset.themeDone = "1";
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.classList.contains("dark") ? "dark" : "light"
  );

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    localStorage.setItem("panel_theme", theme);
  }, [theme]);

  return (
    <button
      type="button"
      className="icon-btn"
      title={theme === "dark" ? "切换到浅色" : "切换到深色"}
      aria-label={theme === "dark" ? "切换到浅色" : "切换到深色"}
      onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
    >
      <Icon name={theme === "dark" ? "sun" : "moon"} />
    </button>
  );
}
