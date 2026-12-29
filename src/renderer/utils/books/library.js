const base = 'https://archive.org'
const valid = id => /^[a-zA-Z0-9_-]+_librivox$/.test(id)
const get = async(url, signal) => {
  const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
  if (!response.ok) throw new Error('LibriVox unavailable')
  return response.json()
}

export const libraryAlbum = async(id, signal) => {
  if (!valid(id)) throw new Error('Unknown collection')
  const data = await get(base + '/metadata/' + id, signal)
  if (!data.metadata.collection?.includes('librivoxaudio') || data.metadata['access-restricted-item'] === 'true') throw new Error('Not public')
  const files = data.files.filter(file => file.source === 'original' && file.name.endsWith('.mp3'))
  files.sort((a, b) => Number(a.track) - Number(b.track) || a.name.localeCompare(b.name, 'en', { numeric: true }))
  if (!files.length) throw new Error('No recordings')
  const chapters = files.map(file => ({
    key: file.name,
    title: file.title || file.name,
    page: 1,
    free: true,
    url: base + '/download/' + id + '/' + encodeURIComponent(file.name),
  }))
  return { chapters, more: false, author: String(data.metadata.creator || 'LibriVox') }
}

const cache = new Map()
export const libraryResults = async(term, signal, page, refresh) => {
  if (!cache.has('books') || refresh) {
    const query = 'collection:librivoxaudio AND (language:chi OR language:zho OR language:Chinese)'
    const data = await get(base + '/advancedsearch.php?q=' + encodeURIComponent(query) + '&fl[]=identifier&fl[]=title&rows=200&output=json', signal)
    cache.set('books', data.response.docs.filter(item => valid(item.identifier)).sort((a, b) => {
      const rank = item => item.title.includes('狄公案') ? 0 : /[一-龥]/.test(item.title) && !item.title.includes('聖經') ? 1 : 2
      return rank(a) - rank(b) || a.title.localeCompare(b.title)
    }))
  }
  const matches = cache.get('books').filter(item => item.title.toLowerCase().includes(term.toLowerCase()))
  const start = (page - 1) * 5
  const checks = await Promise.allSettled(matches.slice(start, start + 5).map(async item => {
    const id = item.identifier
    const album = await libraryAlbum(id, signal)
    const response = await fetch(album.chapters.at(-1).url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), credentials: 'omit', headers: { Range: 'bytes=0-31' },
    })
    await response.body?.cancel()
    if (!response.ok || !response.headers.get('content-type')?.startsWith('audio/')) throw new Error('No audio')
    return { id: 'lv:' + id, title: item.title, author: album.author, cover: base + '/services/img/' + id, verifiedFree: true, count: album.chapters.length }
  }))
  signal.throwIfAborted()
  if (checks.length && checks.every(item => item.status === 'rejected')) throw checks[0].reason
  return { books: checks.flatMap(item => item.status === 'fulfilled' ? [item.value] : []), more: matches.length > start + 5 }
}
