import type { SearchResult } from '@/types/search'

export interface ResultSet {
  query: string
  results: SearchResult[]
}

const base = 'https://example.org/desktop'
export const sampleResults: ResultSet = {
  query: 'Desktop layouts',
  results: [
    { kind: 'web', id: 'grid', title: 'How the desktop grid works', source_name: 'Nexus guide',
      url: base + '/grid', snippet: 'How windows snap into cells and keep their place when the desk changes.' },
    { kind: 'image', id: 'wide', title: 'Wide workspace', source_name: 'Layout studies',
      url: base + '/wide', image_url: base + '/wide.svg', thumbnail_url: base + '/wide.svg', alt_text: 'A wide panel beside two smaller tiles' },
    { kind: 'image', id: 'split', title: 'Split workspace', source_name: 'Layout studies',
      url: base + '/split', image_url: base + '/split.svg', thumbnail_url: base + '/split.svg', alt_text: 'Two equal panels side by side' },
    { kind: 'video', id: 'tour', title: 'Arranging a workspace', source_name: 'Nexus studio',
      url: base + '/tour', thumbnail_url: base + '/tour.svg', duration_seconds: 83, creator: 'Desktop team' },
  ],
}

// The generated contracts carry public URLs. Resolve the known sample images
// locally so rendering this desk never depends on a third-party image server.
const previews: Record<string, string> = {
  [base + '/wide.svg']: new URL('./wide.svg', import.meta.url).href,
  [base + '/split.svg']: new URL('./split.svg', import.meta.url).href,
  [base + '/tour.svg']: new URL('./tour.svg', import.meta.url).href,
}
export function previewUrl(url?: string | null) {
  return url ? previews[url] ?? url : undefined
}
