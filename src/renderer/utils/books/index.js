import { browseProvider, providerChapters, providerOf, providerUrl } from './providers.js'

const read = async(url, signal) => {
  const response = await fetch(url, { signal, credentials: 'omit' })
  if (!response.ok) throw new Error(String(response.status))
  return response.json()
}

const mediaUrl = value => {
  const url = value?.replace(/^http:/, 'https:')
  return /^https:\/\/(?:[\w-]+\.)+xmcdn\.com\//.test(url) ? url : ''
}

const pageCache = new Map()
const readPage = async(id, page, signal, refresh = false) => {
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(page) || page < 1) throw new Error('Invalid album')
  const key = id + '/' + page
  const cached = pageCache.get(key)
  if (!refresh && cached?.expires > Date.now()) return cached.value
  // Same public album listing used by RSSHub's ximalaya route. Access is checked per episode.
  const data = await read('https://mobile.ximalaya.com/mobile/others/ca/album/track/' + id + '/true/' + page + '/200', signal)
  if (data.ret !== 0 || String(data.album?.albumId) !== id || !data.tracks?.list?.length) throw new Error('Missing album')
  const { album, tracks } = data
  const list = tracks.list.map(track => {
    const paid = track.isPaid ?? album.isPaid
    const locked = paid && !track.isFree && !track.isAuthorized
    const url = locked ? '' : mediaUrl(track.playPathAacv224) || mediaUrl(track.playPathAacv164) || mediaUrl(track.playUrl64)
    return { key: String(track.trackId), title: track.title, page, url, locked, paid, created: track.createdAt }
  })
  const value = {
    book: { id, title: album.title, author: album.nickname, cover: mediaUrl(album.coverLarge), paid: album.isPaid },
    pages: tracks.maxPageId,
    total: Number(tracks.totalCount),
    list,
  }
  pageCache.set(key, { value, expires: Date.now() + 300000 })
  if (pageCache.size > 32) pageCache.delete(pageCache.keys().next().value)
  return value
}

const audioBuffers = new Map()
export const resolveChapter = async(book, refresh) => {
  if (book.albumId.startsWith('lv:')) {
    const { libraryAlbum } = await import('./library.js')
    const album = await libraryAlbum(book.albumId.slice(3), AbortSignal.timeout(15000))
    const chapter = album.chapters.find(item => item.key === book.key)
    if (!chapter) throw new Error('Missing recording')
    return chapter.url
  }
  if (book.albumId.startsWith('mf:')) {
    const { pluginUrl } = await import('./musicFree.js')
    if (book.albumId.startsWith('mf:fq:')) {
      const key = book.albumId + ':' + book.key
      if (!refresh && audioBuffers.has(key)) return audioBuffers.get(key)
      const { fanqieAudio } = await import('./fanqie.js')
      const blob = URL.createObjectURL(await fanqieAudio(book.albumId.split(':')[2], book.key, AbortSignal.timeout(120000)))
      if (audioBuffers.has(key)) URL.revokeObjectURL(audioBuffers.get(key))
      audioBuffers.set(key, blob)
      if (audioBuffers.size > 2) {
        const oldest = audioBuffers.keys().next().value
        URL.revokeObjectURL(audioBuffers.get(oldest))
        audioBuffers.delete(oldest)
      }
      return blob
    }
    if (providerOf(book.albumId) !== 'xm') return pluginUrl(book, refresh)
    const id = book.albumId.split(':')[2]
    const page = await readPage(id, book.page, AbortSignal.timeout(15000), refresh)
    const chapter = page.list.find(item => item.key === book.key)
    if (!chapter?.url) throw new Error('Episode unavailable')
    if (chapter.paid) return chapter.url
    return pluginUrl(book, refresh).catch(() => chapter.url)
  }
  if (providerOf(book.albumId) !== 'xm') return providerUrl(book)
  if (!book.page && /^https:\/\/(jt\.ximalaya\.com|podcast\.xmcdn\.com)\//.test(book.url)) return book.url
  const page = await readPage(book.albumId, book.page, AbortSignal.timeout(15000), refresh)
  const chapter = page.list.find(item => item.key === book.key)
  if (!chapter?.url) throw new Error('Episode unavailable')
  return chapter.url
}

export const getChapters = async(id, signal) => {
  if (providerOf(id) !== 'xm') return providerChapters(id, signal)
  const first = await readPage(id, 1, signal)
  const chapters = [...first.list]
  for (let page = 2; page <= first.pages; page += 3) {
    const batch = []
    for (let n = page; n < page + 3 && n <= first.pages; n++) batch.push(readPage(id, n, signal))
    for (const result of await Promise.all(batch)) chapters.push(...result.list)
  }
  if (chapters[0]?.created > chapters[chapters.length - 1]?.created) chapters.reverse()
  return chapters
}

export const loadAlbum = async(book, signal, page = 1) => {
  if (book.id.startsWith('lv:')) {
    const { libraryAlbum } = await import('./library.js')
    return libraryAlbum(book.id.slice(3), signal)
  }
  if (book.id.startsWith('mf:fq:') || book.id.startsWith('mf:qt:') || (book.verifiedFree && book.id.startsWith('mf:bk:'))) {
    const { radioAlbum } = await import('./radio.js')
    const album = await radioAlbum(book.id, signal)
    if (!album) throw new Error('Album access changed')
    return album
  }
  if (!book.id.startsWith('mf:')) return { chapters: await getChapters(book.id, signal), more: false }
  const { albumPage, lanrenDirectory, checkLanren } = await import('./musicFree.js')
  const source = providerOf(book.id)
  const result = await albumPage(book, page, signal).catch(async err => {
    signal.throwIfAborted()
    if (source === 'lr') return lanrenDirectory(book, page, signal)
    if (source === 'xm') return null
    throw err
  })
  if (source === 'lr') return checkLanren(book, result, signal)
  if (source === 'xm') {
    // Supplement the plugin's 20-track window with the full, per-track entitlement list.
    const chapters = await getChapters(book.id.split(':')[2], signal)
    const titles = new Map(result?.chapters.map(item => [item.key, item.title]))
    for (const chapter of chapters) chapter.title = titles.get(chapter.key) || chapter.title
    return { chapters, more: false }
  }
  return result
}

export const freeShelf = async(signal, ids = ['83792615', '88063698', '29517321', '39284436', '73102793', '86944652'], refresh = false) => {
  // Completed series. Recheck every page because providers can change access later.
  if (refresh) pageCache.clear()
  let checked = 0
  const books = []
  for (let i = 0; i < ids.length; i += 2) {
    const results = await Promise.allSettled(ids.slice(i, i + 2).map(async id => {
      const { book, total } = await readPage(id, 1, signal)
      if (book.paid !== false || !total) return
      const chapters = await getChapters(id, signal)
      if (chapters.length !== total || new Set(chapters.map(c => c.key)).size !== total) return
      if (chapters.every(c => !c.paid && !c.locked && c.url)) return { ...book, count: total, verifiedFree: true }
    }))
    signal.throwIfAborted()
    for (const result of results) {
      if (result.status === 'fulfilled') {
        checked++
        if (result.value) books.push(result.value)
      }
    }
  }
  if (ids.length && !checked) throw new Error('No albums reachable')
  return books
}

export const findEdition = async(title, signal) => {
  if (title.length < 2) return
  const { books } = await browseBooks(title, signal, 1, 'mf:xm')
  for (const book of books.filter(item => item.title.includes(title)).slice(0, 3)) {
    const id = book.id.split(':')[2]
    const first = await readPage(id, 1, signal)
    const oldest = first.pages > 1 && !first.list.some(item => item.url)
      ? await readPage(id, first.pages, signal) : first
    if (oldest.list.some(item => item.url)) {
      const chapters = await getChapters(id, signal)
      return { ...book, available: chapters.filter(item => item.url).length, total: chapters.length }
    }
  }
}

const searchBooks = async(term, signal, page) => {
  const match = /^(?:https?:\/\/(?:www\.|m\.)?ximalaya\.com\/album\/)?(\d{5,12})\/?(?:\?.*)?$/.exec(term)
  if (match) return { books: [(await readPage(match[1], 1, signal)).book], more: false }
  const params = new URLSearchParams({ core: 'album', kw: term, page: String(page), rows: '20', device: 'android' })
  const data = await read('https://search.ximalaya.com/front/v1?' + params.toString(), signal)
  const albums = new Map()
  // Search omits some paid editions. Include the original drama alongside related works.
  if (page === 1 && /鬼吹灯|精绝古城|龙岭迷窟|云南虫谷|昆仑神宫|天下霸唱/.test(term)) {
    const featured = await readPage('59325711', 1, signal).catch(() => null)
    if (featured) albums.set(featured.book.id, featured.book)
  }
  for (const item of data.response.docs) {
    if (item.isVideo || item.isDraft || item.isNoCopyright || !item.tracks) continue
    const id = String(item.id)
    if (!albums.has(id)) albums.set(id, { id, title: item.title, author: item.nickname, cover: mediaUrl(item.cover_path), paid: item.is_paid })
  }
  return { books: Array.from(albums.values()), more: page < data.response.totalPage }
}

const catalog = new Map()
export const browseBooks = async(term, signal, page = 1, source = 'xm') => {
  const route = /^https?:\/\/[^/]+\/ximalaya\/album\/(\d+)(?:\/|$|\?)/.exec(term)
  if (route) return searchBooks(route[1], signal, 1)
  if (/^https?:\/\/(?:m|www)\.(?:lrts\.me|lanrentingshu\.com)\//.test(term)) source = 'lr'
  if (source.startsWith('mf:')) {
    const { searchPlugin } = await import('./musicFree.js')
    return searchPlugin(source.slice(3), term, signal, page)
  }
  if (source !== 'xm') return browseProvider(source, term, signal, page)
  const key = page + ':' + term
  const cached = catalog.get(key)
  if (cached?.expires > Date.now()) return cached.result
  if (term) {
    const result = await searchBooks(term, signal, page)
    catalog.set(key, { result, expires: Date.now() + 600000 })
    if (catalog.size > 24) catalog.delete(catalog.keys().next().value)
    return result
  }
  const results = await Promise.allSettled(['玄幻小说', '悬疑推理', '历史故事', '都市小说', '科幻小说'].map(async topic => browseBooks(topic, signal)))
  const groups = results.filter(result => result.status === 'fulfilled').map(result => result.value.books)
  if (!groups.length) throw new Error('Catalog unavailable')
  const mixed = new Map()
  for (let i = 0; i < 10; i++) {
    for (const group of groups) {
      const book = group[i]
      if (book) mixed.set(book.id, book)
    }
  }
  return { books: Array.from(mixed.values()), more: false }
}
