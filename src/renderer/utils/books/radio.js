import { pluginUrl, searchPlugin, syncRadio } from './musicFree.js'

const read = async(url, signal) => {
  const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error' })
  if (!response.ok) throw new Error('Directory unavailable')
  return (await response.json()).data
}

// A free preview is not sufficient. Check every page against the provider's count.
export const radioAlbum = async(albumId, signal) => {
  if (albumId.startsWith('mf:fq:')) {
    const { fanqieAlbum } = await import('./fanqie.js')
    return fanqieAlbum(albumId.slice(6), signal)
  }
  const match = /^mf:(qt:|bk:bookan~album~)(\d+)$/.exec(albumId)
  if (!match) throw new Error('Unknown radio album')
  const qt = match[1] === 'qt:'
  const id = match[2]
  const base = 'https://app.qtfm.cn/m-bff/v2/channel/' + id
  const info = qt ? await read(base, signal) : null
  if (qt && (info.vip_only || info.purchase?.fee !== 0)) return null
  const chapters = []
  let total = info?.program_count
  for (let page = 1; page <= 100; page++) {
    const data = await read(qt
      ? base + '/programs?order=asc&pagesize=100&curpage=' + page
      : 'https://api.bookan.com.cn/voice/album/units?album_id=' + id + '&page=' + page + '&num=50&order=1', signal)
    total ??= Number(data.total)
    const items = qt ? data.programs : data.list
    if (!total || Number(data.total) !== total || !items?.length) return null
    for (const item of items) {
      if (!item.id || (qt ? item.isfree !== true : !/^https?:\/\/[\w.-]+\.bookan\.com\.cn\//.test(item.file))) return null
      chapters.push({ key: qt ? String(item.id) : 'bookan~u~' + id + '~' + item.id, page, title: item.title, free: true })
    }
    if (chapters.length >= total) break
  }
  if (chapters.length !== total || new Set(chapters.map(item => item.key)).size !== total) return null
  return { chapters, more: false, author: info?.podcasters?.[0]?.nick_name }
}

export const radioResults = async(source, term, signal, page) => {
  await syncRadio(source, signal)
  if (source === 'fq') {
    const { fanqieResults } = await import('./fanqie.js')
    return fanqieResults(term, signal, page)
  }
  const size = source === 'qt' ? 30 : 20
  const offset = (page - 1) * 5
  const result = await searchPlugin(source, term || (source === 'qt' ? '悬疑小说' : '历史'), signal, Math.floor(offset / size) + 1)
  const start = offset % size
  const candidates = result.books.slice(start, Math.min(size, start + 5))
  const books = []
  let errors = 0
  for (let i = 0; i < candidates.length; i += 3) {
    const checks = await Promise.allSettled(candidates.slice(i, i + 3).map(async book => {
      if (book.paid) return
      const album = await radioAlbum(book.id, signal)
      if (!album) return
      const last = album.chapters.at(-1)
      await pluginUrl({ albumId: book.id, key: last.key }, true, signal)
      return { ...book, author: album.author || book.author, count: album.chapters.length, verifiedFree: true }
    }))
    signal.throwIfAborted()
    for (const check of checks) {
      if (check.status === 'rejected') errors++
      else if (check.value) books.push(check.value)
    }
  }
  if (errors && errors === candidates.length) throw new Error('No radio sources reachable')
  const more = result.more || start + 5 < result.books.length
  return { books, more }
}
