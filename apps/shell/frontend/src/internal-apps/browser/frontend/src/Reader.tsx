import { MediaSurface, SourceBadge } from '@/ui'
import type { ArticleBlock } from '@/types/agentEvents'
import type { ReadPayload } from './source'

export function Reader({ payload, url, wide }: { payload: ReadPayload; url: string; wide: boolean }) {
  if (payload.kind === 'article') {
    return (
      <article className="w-browser-article">
        <h1 className="w-browser-h1">{payload.title}</h1>
        <div className="w-browser-blocks">
          {payload.blocks.map((b, i) => (
            <Block key={i} block={b} />
          ))}
        </div>
        {payload.evidenceRefs.length > 0 && (
          <footer className="w-browser-evidence">
            {payload.evidenceRefs.map((ref) => (
              <SourceBadge key={ref} source={ref} />
            ))}
          </footer>
        )}
      </article>
    )
  }
  if (payload.kind === 'image') {
    return <MediaSurface src={payload.src} alt={payload.alt} source={payload.source} fit={wide ? 'contain' : 'cover'} caption={url} />
  }
  // Video: the fixture has no stream, so the poster stands in honestly.
  return (
    <MediaSurface
      alt="video poster"
      source={payload.source}
      caption={payload.src ? undefined : 'stream not available offline'}
    >
      {payload.src ? (
        <video className="w-browser-video" controls src={payload.src} poster={payload.poster} />
      ) : (
        <div className="w-browser-video-off" style={payload.poster ? { backgroundImage: `url(${payload.poster})` } : undefined}>
          <span>video fixture · offline</span>
        </div>
      )}
    </MediaSurface>
  )
}

function Block({ block }: { block: ArticleBlock }) {
  switch (block.kind) {
    case 'heading':
      return block.level === 1 ? (
        <h2 className="w-browser-h2">{block.text}</h2>
      ) : (
        <h3 className="w-browser-h3">{block.text}</h3>
      )
    case 'paragraph':
      return <p className="w-browser-p">{block.text}</p>
    case 'list':
      return (
        <ul className="w-browser-ul">
          {block.items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )
  }
}
