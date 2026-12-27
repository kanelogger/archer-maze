// Only the single-file build inserts an in-memory asset table. A regular
// Vite build keeps its normal URLs, caching and on-demand downloads.
declare const bundledMedia: Record<string, string>

export function media(path: string) {
  if (import.meta.env.MODE !== 'portable') return import.meta.env.BASE_URL + path.replace(/^\//, '')
  const url = bundledMedia[path]
  if (!url) throw new Error('Missing embedded game asset ' + path)
  return url
}
