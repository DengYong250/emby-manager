import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ThemeToggle } from './ThemeToggle'

function AccessBrand() {
  return (
    <div className="access-brand">
      <span className="brand-mark console-mark" aria-hidden="true" />
      <span className="brand-name">Emby Console</span>
    </div>
  )
}

export function AccessSkeleton({ label }: { label: string }) {
  return (
    <main className="access-page">
      <span className="sr-only" role="status">{label}</span>
      <div className="access-card access-placeholder" aria-hidden="true">
        <AccessBrand />
        <span className="access-title skeleton skeleton-line sk-access-title" />
        <div className="access-form">
          {[0, 1].map((index) => (
            <div className="field" key={index}>
              <span className="skeleton skeleton-line sk-form-label" />
              <span className="skeleton sk-form-control" />
            </div>
          ))}
          <span className="skeleton sk-form-control" />
        </div>
      </div>
    </main>
  )
}

export function AccessFrame({ title, alternate, children }: {
  title: string
  alternate: { to: string; label: string }
  children: ReactNode
}) {
  return (
    <main className="access-page">
      <section className="access-card" aria-labelledby="access-title">
        <header className="access-header">
          <AccessBrand />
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
