import { runPlugin } from './pluginRuntime.js'
import { fillLanrenPaths } from './providers.js'

// Pinned MusicFree releases. Updating a manifest alone cannot execute new code.
export const plugins = {
  fq: {
    file: 'fanqie-audio',
    version: '1.2.1',
    hash: '06b432ccbc60d2e151a53b2356a064c82e33e7a264065875308cf8ffe332d42f',
    api: [],
    domains: ['novelfmvod.com'],
  },
  qt: {
    file: 'qingting',
    version: '1.1.1',
    hash: '3702d09887968e949b817621559c109338b3ca6999074e24c7b5b985e995cc0d',
    api: ['app.qtfm.cn/m-bff/v1/search/result'],
    domains: ['qtfm.cn', 'qingting.fm'],
  },
  lr: {
    file: 'lrts',
    version: '1.2.0',
    hash: '79f89c8d80389a67365e6e2052cc49cfae235d29cbb4a70b1762120c3b3b04dc',
    api: ['shapi.lanrentingshu.com/lrts/cgi/lragent/search', 'm.lrts.me/ajax/getBookInfo', 'm.lrts.me/ajax/getBookMenu', 'm.lrts.me/ajax/getAlbumInfo', 'm.lrts.me/ajax/getAlbumAudios', 'm.lrts.me/ajax/getPlayPath', 'm.lrts.me/ajax/getListenPath'],
    domains: ['lrts.me', 'lanrentingshu.com', 'lazyaudio.com'],
  },
  bk: {
    file: 'bokantingshu',
    version: '1.0.2',
    hash: '2b57d596118281563ca3b1e3681ed29c7a13ea0b695d4253508ccada81cb8981',
    api: ['es.bookan.com.cn/api/v3/voice/book', 'es.bookan.com.cn/api/v3/voice/album', 'api.bookan.com.cn/voice/album/info', 'api.bookan.com.cn/voice/album/units'],
    domains: ['bookan.com.cn'],
  },
  xm: {
    file: 'ximalaya',
    version: '1.2.6',
    hash: '96f3e6a8325d649e31f2aed8fa92b92eab2c9f97243d5b78d18dccdc8abc9df9',
    api: ['www.ximalaya.com/revision/search', 'mobwsa.ximalaya.com/mobile/playlist/album/page', 'www.ximalaya.com/revision/play/tracks'],
    domains: ['xmcdn.com', 'ximalaya.com'],
  },
}

const codeCache = new Map()
const releaseUrl = plugin => 'https://hebijunge.github.io/musicfree-plugins/plugins/' + plugin.file + '-source.plugin.js'
export const syncRadio = async(source, signal) => {
  const plugin = plugins[source]
  const response = await fetch('https://hebijunge.github.io/musicfree-plugins/sub/githubio/radio.json', {
    credentials: 'omit', redirect: 'error', signal,
  })
  if (!response.ok) throw new Error('Subscription unavailable')
  const manifest = await response.json()
  const release = manifest.plugins.find(item => item.url === releaseUrl(plugin))
  if (release?.sha256 !== plugin.hash || release.version !== plugin.version) throw new Error('Unsupported plugin release')
  return release
}
export const loadPlugin = async source => {
  const plugin = plugins[source]
  if (!plugin?.hash) throw new Error('Unknown plugin')
  if (codeCache.has(source)) return codeCache.get(source)
  const url = releaseUrl(plugin)
  const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(12000) })
  if (!response.ok) throw new Error('Plugin unavailable')
  const bytes = await response.arrayBuffer()
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
  if (hash !== plugin.hash) throw new Error('Plugin version mismatch')
  const code = new TextDecoder().decode(bytes)
  codeCache.set(source, code)
  return code
}

const mediaUrl = (source, value) => {
  if (!value || typeof value !== 'string') return ''
  try {
    const url = new URL(value)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return ''
    if (!plugins[source].domains.some(domain => url.hostname.endsWith('.' + domain))) return ''
    url.protocol = 'https:'
    return url.href
  } catch {
    return ''
  }
}

export const transport = async(source, config, signal) => {
  const url = new URL(config.url)
  if (url.protocol === 'http:') url.protocol = 'https:'
  const binary = config.responseType === 'arraybuffer'
  if (config.method !== 'get' || url.username || url.password || url.port || url.protocol !== 'https:') throw new Error('Unsupported request')
  const redirect = source === 'qt' && url.hostname === 'audio.qingting.fm' && /^\/audiostream\/redirect\/\d+\/\d+$/.test(url.pathname)
  const stream = source === 'qt' && url.hostname === 'app.qtfm.cn' && /^\/m-bff\/v1\/audiostreams\/channel\/\d+\/program\/\d+$/.test(url.pathname)
  if (!redirect && !stream && (binary ? !mediaUrl(source, url.href) : !plugins[source].api.includes(url.hostname + url.pathname))) throw new Error('Unsupported endpoint')
  for (const [key, value] of Object.entries(config.params ?? {})) url.searchParams.set(key, String(value))
  const response = await fetch(url, {
    signal,
    credentials: 'omit',
    redirect: redirect ? 'follow' : 'error',
    referrerPolicy: 'no-referrer',
    headers: binary || redirect ? { Range: 'bytes=0-15' } : {},
  })
  if (!response.ok) throw new Error('HTTP ' + String(response.status))
  if (redirect) {
    // Fetch follows cross-origin redirects. Expose the validated CDN location to the plugin.
    await response.body?.cancel()
    const location = mediaUrl(source, response.url)
    if (!response.redirected || !location) throw new Error('Missing audio redirect')
    return { status: 302, headers: { location } }
  }
  const result = { status: response.status, headers: Object.fromEntries(response.headers.entries()) }
  if (binary) {
    const reader = response.body.getReader()
    try {
      const { value } = await reader.read()
      result.bytes = Array.from(value.slice(0, 16))
    } finally {
      await reader.cancel()
    }
  } else result.data = await response.json()
  return result
}

const call = async(source, method, args, signal) => {
  const code = await loadPlugin(source)
  signal.throwIfAborted()
  return runPlugin(code, method, args, async config => transport(source, config, signal))
}

export const searchPlugin = async(source, term, signal, page) => {
  const result = await call(source, 'search', [term || (source === 'bk' ? '三国' : '悬疑小说'), page, 'album'], signal)
  return {
    more: result.isEnd === false && result.data.length > 0,
    books: result.data.map(item => ({
      id: 'mf:' + source + ':' + String(item.id),
      title: item.title,
      author: item.artist,
      cover: mediaUrl(source, item.artwork),
      paid: !!item.fee,
    })),
  }
}

export const albumPage = async(book, page, signal) => {
  const [, source, id] = book.id.split(':')
  const result = await call(source, 'getAlbumInfo', [{ id, title: book.title, artist: book.author, artwork: book.cover }, page], signal)
  return {
    more: result.isEnd === false && result.musicList.length > 0,
    chapters: result.musicList.map(item => ({
      key: String(item.id), page, title: item.title, locked: !!item.fee || /｜付费$/.test(item.title),
    })),
  }
}

const streams = new Map()
export const checkLanren = async(book, result, signal) => {
  const [, kind, id] = book.id.split('~')
  if (!/^\d+$/.test(id)) throw new Error('Invalid ID')
  const list = result.chapters.map(chapter => ({
    key: chapter.key.split('~')[3], locked: chapter.locked, url: chapter.url, chapter,
  }))
  await fillLanrenPaths(id, kind === 'album', list, signal)
  for (const { chapter, url } of list) {
    if (chapter.locked || !url) continue
    chapter.url = url
    if (streams.size >= 100) streams.delete(streams.keys().next().value)
    streams.set(book.id + ':' + chapter.key, { url, expires: Date.now() + 120000 })
  }
  return result
}

export const pluginUrl = async(book, refresh = false, signal = AbortSignal.timeout(18000)) => {
  const [, source, id] = book.albumId.split(':')
  const cacheKey = book.albumId + ':' + book.key
  const cached = streams.get(cacheKey)
  if (!refresh && cached?.expires > Date.now()) return cached.url
  if (source === 'fq') {
    const { fanqieAudio } = await import('./fanqie.js')
    return URL.createObjectURL(await fanqieAudio(id, book.key, signal))
  }
  const track = source === 'qt' ? { id: book.key, __channel_id: id } : { id: book.key, __albumId: id }
  const result = await call(source, 'getMediaSource', [track, 'standard'], signal)
  const url = mediaUrl(source, result?.url)
  if (!url) throw new Error('Plugin did not return a stream')
  if (streams.size >= 32) streams.delete(streams.keys().next().value)
  streams.set(cacheKey, { url, expires: Date.now() + 120000 })
  return url
}

export const lanrenDirectory = async(book, page, signal) => {
  const [, kind, id] = book.id.split('~')
  if (!/^\d+$/.test(id)) throw new Error('Invalid ID')
  const album = kind === 'album'
  const url = album
    ? 'https://www.lanrentingshu.com/api/album/getAlbumAudios?ablumnId=' + id + '&sortType=0'
    : 'https://m.lrts.me/ajax/getBookMenu?bookId=' + id + '&pageNum=' + page + '&pageSize=50'
  const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error' })
  const data = await response.json()
  if (data.status !== 0 || !Array.isArray(data.list)) throw new Error('Directory unavailable')
  return {
    more: album ? page * 50 < data.list.length : data.list.length === 50 && page * 50 < data.sections,
    chapters: (album ? data.list.slice((page - 1) * 50, page * 50) : data.list).map(item => ({
      key: album ? 'lrts~a~' + id + '~' + item.audioId : 'lrts~b~' + id + '~' + item.section + '~' + (item.sectionId || item.id),
      page,
      title: item.name,
      url: item.payType === 0 && !item.cantListen ? mediaUrl('lr', item.path) : '',
      locked: item.payType !== 0 || !!item.cantListen,
    })),
  }
}
