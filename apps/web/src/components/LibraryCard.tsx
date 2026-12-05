import { useState } from 'react'
import type { LibraryItem } from '../api'
import { Icon } from './Icon'

export function LibraryCard({ item }: { item: LibraryItem }) {
  const [failed, setFailed] = useState<string | null>(null)

  return (
    <article className="library-card">
      <div className="library-art">
        {item.poster && item.poster !== failed ? (
          <img src={item.poster} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
            onError={() => setFailed(item.poster)} />
        ) : (
          <span className="library-placeholder" aria-hidden="true"><Icon name={item.type === 'Series' ? 'tv' : 'film'} size={24} /></span>
        )}
        {item.rating !== null && item.rating > 0 && <span className="library-rating" aria-label={`评分 ${item.rating.toFixed(1)}`}>{item.rating.toFixed(1)}</span>}
      </div>
      <div className="library-copy">
        <h2 className="library-title" title={item.name}>{item.name}</h2>
        <p className="library-meta">
          <span>{item.type === 'Series' ? '剧集' : '电影'}{item.year ? ` · ${item.year}` : ''}</span>
        </p>
      </div>
    </article>
  )
}
