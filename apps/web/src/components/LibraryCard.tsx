import { memo, useState } from 'react'
import type { LibraryItem } from '../api'
import { Icon } from './Icon'

function LibraryPoster({ src, type }: { src: LibraryItem['poster']; type: LibraryItem['type'] }) {
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')

  if (!src || state === 'failed') {
    return (
      <span className="library-placeholder" aria-hidden="true">
        <Icon name={type === 'Series' ? 'tv' : 'film'} size={26} />
        <span>无封面</span>
      </span>
    )
  }

  return (
    <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
      data-ready={state === 'ready' || undefined}
      onLoad={async ({ currentTarget: image }) => {
        try {
          await image.decode()
          if (image.isConnected) setState('ready')
        } catch {
          if (image.isConnected) setState('failed')
        }
      }}
      onError={() => setState('failed')} />
  )
}

export const LibraryCard = memo(function LibraryCard({ item }: { item: LibraryItem }) {
  return (
    <article className="library-card">
      <div className="library-art">
        <LibraryPoster key={item.poster} src={item.poster} type={item.type} />
        <span className="library-kind" aria-label={item.type === 'Series' ? '剧集' : '电影'}>{item.type === 'Series' ? 'TV' : 'MOVIE'}</span>
      </div>
      <div className="library-copy">
        <h2 className="library-title" title={item.name}>{item.name}</h2>
        <p className="library-meta">
          <span className="library-year"><Icon name="calendar" size={13} />{item.premiereDate ?? item.year ?? '—'}</span>
          {item.rating !== null && item.rating > 0 && <span className="library-rating" aria-label={`评分 ${item.rating.toFixed(1)}`}>{item.rating.toFixed(1)} 分</span>}
        </p>
      </div>
    </article>
  )
})
