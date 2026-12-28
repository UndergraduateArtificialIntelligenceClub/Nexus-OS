import type { ReactNode } from 'react'
import { Bubble, Button, Micro, SourceBadge, Text } from '@/ui'
import './results.css'

interface SearchHitProps {
  title: string
  url: string
  source: string
  snippet?: string
  duration?: string
  preview?: ReactNode
  onOpen: () => void
}

export function SearchHit({ title, url, source, snippet, duration, preview, onOpen }: SearchHitProps) {
  return (
    <Button className="search-hit" title={url} onClick={onOpen}>
      {preview}
      <SourceBadge source={source} />
      <Text as="span" className="search-hit-title">{title}</Text>
      {snippet && <Bubble as="span" className="search-hit-snippet">{snippet}</Bubble>}
      {duration && <Micro>{duration}</Micro>}
    </Button>
  )
}
