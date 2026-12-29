const json = async(url, signal) => {
  const response = await fetch(url, { credentials: 'omit', signal })
  if (!response.ok) throw new Error(String(response.status))
  return response.json()
}

// Manifest entries are resolved to locally pinned adapters.
export const checkFeeds = async signal => {
  const feeds = await Promise.allSettled([
    json('https://hebijunge.github.io/musicfree-plugins/sub/githubio/radio.json', signal).then(({ plugins }) => {
      const sources = new Map([['懒人听书', 'lr'], ['博看听书', 'bk'], ['喜马拉雅', 'xm']])
      const matched = plugins.filter(p => sources.has(p.name) && typeof p.version === 'string')
      if (!matched.length) throw new Error('No supported providers')
      return { sources: matched.map(p => ({ id: sources.get(p.name), version: p.version })) }
    }),
    json('https://raw.githubusercontent.com/freefly22/tingshu-free-jar/main/source.json', signal).then(data => {
      if (data.entry_package !== 'free_all' || !Number.isInteger(data.version)) throw new Error('Invalid manifest')
      return { version: 'free_all v' + data.version }
    }),
  ])
  return feeds.map(feed => feed.status === 'fulfilled' ? feed.value : null)
}

const safeUrl = (url, domain) => {
  if (typeof url !== 'string') return ''
  try {
    const parsed = new URL(url)
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.port || !parsed.hostname.endsWith('.' + domain)) return ''
    parsed.protocol = 'https:'
    return parsed.href
  } catch {
    return ''
  }
}

const bookanSearch = async(term, signal, page) => {
  const params = new URLSearchParams({ instanceId: '25304', keyword: term, pageNum: String(page), limitNum: '20' })
  const { data } = await json('https://es.bookan.com.cn/api/v3/voice/book?' + params.toString(), signal)
  return {
    more: page < data.last_page,
    books: data.list.map(item => ({
      id: 'bk-' + item.id,
      title: item.name,
      author: item.extra?.author || item.press,
      cover: safeUrl(item.cover, 'bookan.com.cn'),
    })),
  }
}

const lanrenSearch = async(term, signal, page) => {
  const link = /^https?:\/\/(?:m|www)\.(?:lrts\.me|lanrentingshu\.com)\/(album|book)\/(\d+)/.exec(term)
  if (link) {
    const isAlbum = link[1] === 'album'
    const result = await json('https://m.lrts.me/ajax/' + (isAlbum ? 'getAlbumInfo' : 'getBookInfo') + '?id=' + link[2], signal)
    const item = isAlbum ? result.ablumn : result
    if (!item?.name) throw new Error('Missing album')
    return { more: false, books: [{ id: (isAlbum ? 'lr2-' : 'lr1-') + link[2], title: item.name, author: item.announcer, cover: safeUrl(item.bestCover || item.cover, 'lrts.me') }] }
  }
  const params = new URLSearchParams({ keyword: term, pageSize: '20', pageNo: String(page - 1), type: '0' })
  const { data } = await json('https://shapi.lanrentingshu.com/lrts/cgi/lragent/search?' + params.toString(), signal)
  const books = data.items.filter(item => [1, 2].includes(item.entityType)).map(item => ({
    id: 'lr' + item.entityType + '-' + item.entityId,
    title: item.name,
    author: item.announcer || item.author,
    cover: safeUrl(item.cover, 'lrts.me'),
  }))
  return { more: books.length === 20, books }
}

export const providerOf = id => id?.startsWith('lv:') ? 'lv' : id?.startsWith('mf:') ? id.split(':')[1] : id?.startsWith('bk-') ? 'bk' : id?.startsWith('lr') ? 'lr' : 'xm'

export const browseProvider = async(source, term, signal, page) => {
  const search = source === 'bk' ? bookanSearch : lanrenSearch
  return search(term || (source === 'bk' ? '三国' : '免费评书'), signal, page)
}

const bookanPage = async(id, page, signal) => {
  const { data } = await json('https://api.bookan.com.cn/voice/album/units?album_id=' + id + '&page=' + page + '&num=50&order=1', signal)
  return {
    pages: data.last_page,
    list: data.list.map(item => ({ key: String(item.id), title: item.title, page, url: safeUrl(item.file, 'bookan.com.cn') })),
  }
}

const lanrenPage = async(id, page, signal, album) => {
  const data = await json(album
    ? 'https://www.lanrentingshu.com/api/album/getAlbumAudios?ablumnId=' + id + '&sortType=0'
    : 'https://m.lrts.me/ajax/getBookMenu?bookId=' + id + '&pageNum=' + page + '&pageSize=50', signal)
  if (data.status !== 0 || !Array.isArray(data.list)) throw new Error('No anonymous directory')
  const list = data.list.filter(item => item.payType === 0).map(item => ({
    key: String(album ? item.audioId : item.section),
    title: item.name,
    page,
    url: safeUrl(item.path, 'lrts.me'),
  }))
  await fillLanrenPaths(id, album, list, signal)
  return { pages: album ? 1 : Math.ceil(data.count / 50), list }
}

export const fillLanrenPaths = async(id, album, list, signal) => {
  const pending = list.filter(item => !item.url && !item.locked && /^\d+$/.test(item.key))
  for (let start = 0; start < pending.length; start += 50) {
    const missing = pending.slice(start, start + 50)
    const params = new URLSearchParams({
      entityId: id,
      entityType: album ? '2' : '3',
      opType: '1',
      sections: '[' + missing.map(item => item.key).join(',') + ']',
      type: '0',
    })
    const paths = await json('https://m.lrts.me/ajax/getPlayPath?' + params.toString(), signal)
    if (paths.status === 0 && Array.isArray(paths.list)) {
      for (const item of paths.list) {
        const key = String(album ? item.audioId ?? item.id : item.section)
        const entry = missing.find(chapter => chapter.key === key)
        if (entry) entry.url = safeUrl(item.path, 'lrts.me')
      }
    }
  }
}

const readPage = async(albumId, page, signal) => {
  const match = /^(bk|lr1|lr2)-(\d+)$/.exec(albumId)
  if (!match || !Number.isSafeInteger(page) || page < 1) throw new Error('Invalid book')
  return match[1] === 'bk' ? bookanPage(match[2], page, signal) : lanrenPage(match[2], page, signal, match[1] === 'lr2')
}

export const providerChapters = async(id, signal) => {
  const first = await readPage(id, 1, signal)
  const chapters = [...first.list]
  for (let page = 2; page <= first.pages; page++) {
    chapters.push(...(await readPage(id, page, signal)).list)
  }
  return chapters
}

export const providerUrl = async book => {
  const { list } = await readPage(book.albumId, book.page, AbortSignal.timeout(15000))
  const chapter = list.find(item => item.key === book.key)
  if (!chapter?.url) throw new Error('No public stream')
  return chapter.url
}
