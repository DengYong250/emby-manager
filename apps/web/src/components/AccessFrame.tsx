import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ThemeToggle } from './ThemeToggle'

export function AccessFrame({ title, alternate, children }: {
  title: string
  alternate: { to: string; label: string }
  children: ReactNode
}) {
  return (
    <main className="access-page">
      <section className="access-card" aria-labelledby="access-title">
        <header className="access-header">
          <div className="access-brand">
            <span className="brand-mark console-mark" aria-hidden="true" />
            <span className="brand-name">Emby Console</span>
          </div>
          <ThemeToggle />
        </header>
        <h1 className="access-title" id="access-title">{title}</h1>
        {children}
        <footer className="access-footer">
          <Link to={alternate.to} className="link">{alternate.label}</Link>
        </footer>
      </section>
    </main>
  )
}
