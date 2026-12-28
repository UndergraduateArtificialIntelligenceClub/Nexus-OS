import { useState } from 'react'
import { openPath } from '@tauri-apps/plugin-opener'
import { ArticleReader, Button, EmptyState, MediaSurface } from '@/ui'
import type { AppProps } from '@/apps/types'
import { useActiveReader, useMedia, type DocumentPayload } from '@/apps/mediaInbox'
import './reader.css'

// The reader widget: the document, article, or image most recently sent to it
// through the media inbox. Size and mode go to the reader as its layout key,
// so it keeps the same paragraph at the top through resize, fullscreen, and
// the dock.

const DOC_LABELS: Record<string, string> = {
  pdf: 'pdf document',
  docx: 'word document',
  excel: 'spreadsheet',
  pptx: 'presentation',
}

function DocumentView({ doc }: { doc: DocumentPayload }) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const openExternal = async () => {
    setBusy(true)
    setError(null)
    try {
      await openPath(doc.path)
    } catch (e) {
      setError(e instanceof Error ? e.message : "couldn't open that file.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="w-reader w-reader-doc">
      <header className="w-reader-doc-head">
        <div className="w-reader-doc-meta">
          <strong className="w-reader-doc-title">{doc.title}</strong>
          <span className="w-reader-doc-kind">{DOC_LABELS[doc.docType] ?? doc.docType}</span>
        </div>
        {doc.canOpen && (
          <Button variant="action" onClick={() => void openExternal()} disabled={busy}>
            {busy ? 'opening…' : 'open with system app'}
          </Button>
        )}
      </header>
      {error && <p className="w-reader-doc-error">{error}</p>}
      {doc.docType === 'pdf' && doc.src ? (
        <iframe className="w-reader-pdf" src={doc.src} title={doc.title} />
      ) : (
        <div className="w-reader-doc-card">
          <p className="w-reader-doc-path">{doc.path}</p>
          <p className="w-reader-doc-hint">
            {doc.canOpen
              ? 'this document format opens in your system viewer.'
              : 'document preview requires the desktop app.'}
          </p>
        </div>
      )}
    </div>
  )
}

export function ReaderApp({ size, mode }: AppProps) {
  const active = useActiveReader()
  const article = useMedia('article')
  const image = useMedia('image')
  const doc = useMedia('document')

  const chosen =
    active === 'document' && doc
      ? 'document'
      : active === 'image' && image
        ? 'image'
        : active === 'article' && article
          ? 'article'
          : article
            ? 'article'
            : image
              ? 'image'
              : doc
                ? 'document'
                : null

  if (chosen === 'document' && doc) {
    return <DocumentView doc={doc} />
  }
  if (chosen === 'image' && image) {
    return (
      <div className="w-reader w-reader-image" data-size={size}>
        <MediaSurface
          className="w-reader-surface"
          src={image.src}
          alt={image.alt}
          fit="contain"
          source={image.source}
        />
      </div>
    )
  }
  if (chosen === 'article' && article) {
    return <ArticleReader className="w-reader" title={article.title} blocks={article.blocks} evidenceRefs={article.evidenceRefs} layoutKey={`${size}:${mode}`} />
  }
  return <EmptyState className="w-reader-empty" hint="open a document, article, or image from the browser or files" />
}
