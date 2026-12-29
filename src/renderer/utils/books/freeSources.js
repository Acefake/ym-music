import { browseBooks, freeShelf } from './index.js'

export const parseFeed = (value, fallback = '') => {
  const data = Array.isArray(value) ? { albums: value } : value
  if (!Array.isArray(data?.albums) || !data.albums.length || data.albums.length > 500) throw new Error('Invalid album list')
  const albums = data.albums.map(item => {
    const match = /^(?:https:\/\/(?:(?:www\.|m\.)?ximalaya\.com|[^/]+\/ximalaya)\/album\/)?(\d{5,12})\/?(?:\?.*)?$/.exec(String(item).trim())
    if (!match) throw new Error('Expected Ximalaya album ID or link')
    return match[1]
  })
  return { name: String(data.name || fallback || albums[0]).trim().slice(0, 60), albums: [...new Set(albums)] }
}

export const onlineFeed = async(address, signal) => {
  const url = new URL(address)
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Expected HTTPS')
  if (/^\/(?:ximalaya\/)?album\/\d+\/?$/.test(url.pathname)) return parseFeed([url.href])
  const response = await fetch(url, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal })
  if (!response.ok) throw new Error('Feed unavailable')
  return { ...parseFeed(await response.json(), url.hostname), address: url.href }
}

export const freeResults = async(feed, term, signal, page = 1, refresh = false) => {
  if (feed.id === 'library') {
    const { libraryResults } = await import('./library.js')
    return libraryResults(term, signal, page, refresh)
  }
  if (feed.radio) {
    const { radioResults } = await import('./radio.js')
    return radioResults(feed.radio, term, signal, page)
  }
  if (feed.albums) {
    const start = (page - 1) * 12
    const books = await freeShelf(signal, feed.albums.slice(start, start + 12), refresh)
    return { books: books.filter(b => (b.title + b.author).toLowerCase().includes(term.toLowerCase())), more: feed.albums.length > start + 12 }
  }
  if (!term && !feed.topic) return { books: await freeShelf(signal, undefined, refresh), more: false }
  const result = await browseBooks(term || feed.topic, signal, page, 'xm')
  const ids = result.books.filter(book => !book.paid).map(book => book.id)
  return { books: await freeShelf(signal, ids, refresh), more: result.more }
}
