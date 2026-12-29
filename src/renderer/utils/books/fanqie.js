import { loadPlugin } from './musicFree.js'
import { runPlugin } from './pluginRuntime.js'

// Fanqie uses fetch instead of axios. Host requests enforce the actual deadline.
const shim = `
const AbortSignal = { timeout: ms => ({ timeout: ms }) }
const fetch = async (url, options = {}) => {
  const res = await require('axios')({ ...options, url })
  return {
    ok: true, status: res.status,
    headers: { get: key => res.headers?.[key.toLowerCase()] },
    arrayBuffer: async () => res.data,
    json: async () => res.data,
    text: async () => JSON.stringify(res.data)
  }
}
`
const endpoints = new Set([
  'GET https://api.novelfm.com/novelfm/bookmall/tab_v2/v1/',
  'GET https://api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/directory/all_items/v',
  'POST https://api5-sinfonlinea.novelfm.com/novelfm/playerapi/video_model/mget/v1/',
])

// Chromium drops the plugin's User-Agent and may return an empty directory.
// Only the pinned JSON routes below use Node, never arbitrary plugin URLs.
const requestJson = (url, config, headers, signal) => new Promise((resolve, reject) => {
  const https = globalThis.process.getBuiltinModule('https')
  if (config.body) headers['Content-Length'] = new TextEncoder().encode(config.body).length
  const req = https.request(url, { method: config.method, headers, signal }, response => {
    response.on('error', reject)
    if (response.statusCode !== 200) {
      response.resume()
      reject(new Error('Fanqie unavailable'))
      return
    }
    let text = ''
    response.setEncoding('utf8')
    response.on('data', chunk => {
      text += chunk
      if (text.length > 8000000) response.destroy(new Error('Directory too large'))
    })
    response.on('end', () => {
      try { resolve(JSON.parse(text)) } catch (err) { reject(err) }
    })
  })
  req.on('error', reject)
  req.end(config.body)
})

export const plainAudio = bytes => {
  let head = ''
  for (let i = 0; i < Math.min(bytes.length, 2048); i++) head += String.fromCharCode(bytes[i])
  return head.includes('mp4a') && !head.includes('enca') && !head.includes('sinf')
}

// CDNs occasionally reset a single Range request; retry only if the caller's signal is still live.
const fetchAudio = async(url, options) => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(url, options)
    } catch (err) {
      if (attempt || options.signal?.aborted) throw err
    }
  }
}

const invoke = async(method, args, signal, state) => {
  const code = await loadPlugin('fq')
  return runPlugin(shim + code, method, args, async config => {
    const url = new URL(config.url)
    const options = { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal }
    if (url.username || url.password || url.port || url.protocol !== 'https:') throw new Error('Invalid URL')
    if (method === 'getMediaSource' && url.hostname.endsWith('.novelfmvod.com') && config.method === 'GET') {
      const response = await fetchAudio(url, { ...options, headers: { Range: 'bytes=0-2047' } })
      if (response.status !== 206 || !response.headers.get('content-type')?.startsWith('audio/')) {
        await response.body?.cancel()
        throw new Error('No public audio')
      }
      const bytes = new Uint8Array(await response.arrayBuffer())
      const range = /^bytes 0-2047\/(\d+)$/.exec(response.headers.get('content-range') || '')
      if (bytes.length !== 2048 || !range || Number(range[1]) < 65536 || String.fromCharCode(...bytes.slice(4, 8)) !== 'ftyp') throw new Error('Invalid audio')
      state.stream = url.href
      state.plain = plainAudio(bytes)
      return { status: 206, headers: Object.fromEntries(response.headers.entries()), bytes: Array.from(bytes) }
    }
    if (!endpoints.has(config.method + ' ' + url.origin + url.pathname)) throw new Error('Unsupported endpoint')
    const headers = Object.fromEntries(Object.entries(config.headers || {}).filter(([name]) => /^(user-agent|content-type|x-argus|x-ladon|x-khronos|x-ss-req-ticket|x-ss-stub)$/i.test(name)))
    const data = await requestJson(url, config, headers, signal)
    if (url.pathname.includes('/directory/')) state.directory = data.data
    if (url.pathname.includes('/video_model/mget/')) state.playInfo = data.data
    return { status: 200, data }
  })
}

// Fanqie's public directory lists every chapter in one response. Pricing fields
// moved across API versions: older payloads carry book_pay_info, newer ones put
// totals and per-tier prices on book_info. Either shape must prove everything is free.
export const freeDirectory = directory => {
  const info = directory?.book_info
  const items = directory?.item_data_list
  if (!info || !Array.isArray(items) || !items.length) return false
  const zero = value => value === undefined || value === null || value === '' || Number(value) === 0
  if (String(info.vip_book) !== '0' || info.total_price == null || Number(info.total_price) !== 0) return false
  if (!zero(info.base_price) || !zero(info.custom_total_price) || !zero(info.discount_price) || !zero(info.discount_custom_total_price)) return false
  if (info.book_pay_info) {
    let prices
    try { prices = Object.values(JSON.parse(info.book_pay_info)) } catch { return false }
    if (prices.length && !prices.every(p => p?.default?.free_ratio === 100 && Number(p.default.vip_book) === 0 && Number(p.default.base_price) === 0)) return false
  }
  if (!items.every(item => item && item.item_id != null && String(item.item_id) && typeof item.title === 'string')) return false
  return new Set(items.map(item => String(item.item_id))).size === items.length
}

// spade_a -> decryption_key, ported from the open-source TT DRM research in
// yy1234567890-09876543q/fanqie-drm (MIT). Only the direct V1/V2 hex form is accepted.
export const deriveKey = spadeB64 => {
  if (typeof spadeB64 !== 'string' || !spadeB64) return null
  let b
  try { b = Uint8Array.from(atob(spadeB64), char => char.charCodeAt(0)) } catch { return null }
  const length = b.length
  if (length < 8) return null
  const v = b[0] ^ b[1] ^ b[2]
  const headLen = v - 48
  const tailLen = length - v + 47
  if (!(headLen > 0 && headLen <= 8 && tailLen > 0 && tailLen <= length)) return null
  const k = b[length - headLen - 2] ^ b[length - headLen - 1]
  const head = Array.from(b.subarray(length - headLen), value => String.fromCharCode(value ^ k)).join('')
  const isV2 = head === 'app_v2' || head === 'web_v2'
  const data = Uint8Array.from(b.subarray(1, 1 + tailLen))
  if (isV2) {
    for (let i = 0; i + 1 < data.length; i += 2) {
      const swap = data[i]
      data[i] = data[i + 1]
      data[i + 1] = swap
    }
  }
  const popcount = value => {
    let count = 0
    for (let n = value; n; n >>>= 1) count += n & 1
    return count
  }
  const out = new Uint8Array(data.length)
  for (let i = 0; i < data.length; i++) {
    const previous2 = i >= 2 ? data[i - 2] : (i === 0 ? 0xFA : 0x55)
    const previous1 = i >= 1 ? data[i - 1] : 0x55
    const delta = -(21 + popcount(i))
    out[i] = isV2
      ? ((data[i] ^ previous2) - previous1 + delta) & 0xFF
      : ((data[i] ^ previous2) + delta) & 0xFF
  }
  let versionLength = 1
  try { versionLength = Number.parseInt(String.fromCharCode(out[0]), 16) || 1 } catch {}
  const key = Array.from(out.subarray(1, out.length - versionLength), value => String.fromCharCode(value)).join('')
  const version = Array.from(out.subarray(out.length - versionLength), value => String.fromCharCode(value)).join('')
  if (!/^[0-9a-f]+$/i.test(key) || (key.length !== 32 && key.length !== 64) || version === '2') return null
  return key.toLowerCase()
}

const textAt = (bytes, offset, length) => {
  let output = ''
  for (let i = 0; i < length; i++) output += String.fromCharCode(bytes[offset + i])
  return output
}
const writeType = (bytes, offset, type) => {
  for (let i = 0; i < 4; i++) bytes[offset + i] = type.charCodeAt(i)
}
const readBoxes = (bytes, start, end) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const boxes = []
  let offset = start
  while (offset + 8 <= end) {
    let size = view.getUint32(offset)
    const type = textAt(bytes, offset + 4, 4)
    let header = 8
    if (size === 1) {
      if (offset + 16 > end) break
      size = Number(view.getBigUint64(offset + 8))
      header = 16
    } else if (size === 0) {
      size = end - offset
    }
    if (size < header || offset + size > end) break
    boxes.push({ type, start: offset, size, header })
    offset += size
  }
  return boxes
}
const childBoxes = (bytes, box) => readBoxes(bytes, box.start + box.header, box.start + box.size)
const findPath = (bytes, startBox, path) => {
  let current = [startBox]
  for (const name of path) {
    const next = []
    for (const box of current) {
      for (const child of childBoxes(bytes, box)) {
        if (child.type === name) next.push(child)
      }
    }
    if (!next.length) return []
    current = next
  }
  return current
}

// Decrypts ISO CENC AES-CTR audio samples in place and strips protection markers
// from the unencrypted MP4 container so Chromium can play the result directly.
export const decryptCenc = (input, keyHex) => {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  if (!/^[0-9a-f]+$/i.test(keyHex) || (keyHex.length !== 32 && keyHex.length !== 64)) throw new Error('Invalid decryption key')
  const crypto = globalThis.process?.getBuiltinModule?.('crypto')
  if (!crypto?.createCipheriv) throw new Error('Audio decryptor unavailable')
  const root = readBoxes(bytes, 0, bytes.length)
  const moov = root.find(box => box.type === 'moov')
  if (!moov) throw new Error('Invalid audio container')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let track = null
  for (const trak of childBoxes(bytes, moov).filter(box => box.type === 'trak')) {
    const stbl = findPath(bytes, trak, ['mdia', 'minf', 'stbl'])[0]
    if (!stbl) continue
    const children = childBoxes(bytes, stbl)
    const find = type => children.find(box => box.type === type)
    const stsz = find('stsz')
    const stco = find('stco')
    const stsc = find('stsc')
    const senc = find('senc')
    if (stsz && stco && stsc && senc) { track = { children, stsz, stco, stsc, senc, saiz: find('saiz'), stsd: find('stsd') }; break }
  }
  if (!track) throw new Error('Unsupported encrypted audio')
  const { children, stsz, stco, stsc, senc, saiz, stsd } = track
  const payload = box => box.start + box.header
  const defaultSize = view.getUint32(payload(stsz) + 4)
  const sampleCount = view.getUint32(payload(stsz) + 8)
  if (!sampleCount || sampleCount > 2000000) throw new Error('Invalid sample table')
  const sizes = []
  if (defaultSize) for (let i = 0; i < sampleCount; i++) sizes.push(defaultSize)
  else for (let i = 0, offset = payload(stsz) + 12; i < sampleCount; i++, offset += 4) sizes.push(view.getUint32(offset))
  const chunkCount = view.getUint32(payload(stco) + 4)
  const chunkOffsets = []
  for (let i = 0, offset = payload(stco) + 8; i < chunkCount; i++, offset += 4) chunkOffsets.push(view.getUint32(offset))
  const entryCount = view.getUint32(payload(stsc) + 4)
  const entries = []
  for (let i = 0, offset = payload(stsc) + 8; i < entryCount; i++, offset += 12) entries.push([view.getUint32(offset), view.getUint32(offset + 4)])
  const offsets = []
  let sampleIndex = 0
  for (let chunk = 1; chunk <= chunkCount; chunk++) {
    let perChunk = 1
    for (const [firstChunk, samples] of entries) if (chunk >= firstChunk) perChunk = samples
    if (sampleIndex >= sampleCount) break
    let offset = chunkOffsets[chunk - 1]
    for (let i = 0; i < perChunk && sampleIndex < sampleCount; i++, sampleIndex++) {
      offsets.push(offset)
      offset += sizes[sampleIndex]
    }
  }
  if (offsets.length !== sampleCount) throw new Error('Invalid sample table')
  const flags = view.getUint32(payload(senc)) & 0xFFFFFF
  if (flags & 2) throw new Error('Unsupported encrypted audio layout')
  const ivCount = view.getUint32(payload(senc) + 4)
  const ivSize = saiz ? (bytes[payload(saiz) + 4] || 8) : 8
  if (ivCount < 1 || ivCount > sampleCount || ivSize > 16) throw new Error('Invalid sample encryption')
  const ivs = []
  for (let i = 0, offset = payload(senc) + 8; i < ivCount; i++, offset += ivSize) ivs.push(bytes.subarray(offset, offset + ivSize))
  const output = Uint8Array.from(bytes)
  const key = Uint8Array.from(keyHex.match(/../g), value => Number.parseInt(value, 16))
  const algorithm = key.length === 32 ? 'aes-256-ctr' : 'aes-128-ctr'
  for (let i = 0; i < sampleCount; i++) {
    const offset = offsets[i]
    const size = sizes[i]
    if (offset + size > output.length) throw new Error('Invalid sample table')
    const iv = new Uint8Array(16)
    iv.set(ivs[i] || ivs[ivs.length - 1])
    const cipher = crypto.createCipheriv(algorithm, key, iv)
    output.set(cipher.update(output.subarray(offset, offset + size)), offset)
  }
  if (stsd) {
    const entries = readBoxes(output, payload(stsd) + 8, stsd.start + stsd.size)
    for (const entry of entries) {
      if (entry.type !== 'enca') continue
      writeType(output, entry.start + 4, 'mp4a')
      const header = entry.start + entry.header + 28
      if (header < entry.start + entry.size) {
        for (const child of readBoxes(output, header, entry.start + entry.size)) {
          if (child.type === 'sinf') writeType(output, child.start + 4, 'free')
        }
      }
    }
  }
  for (const box of children) if (['senc', 'saiz', 'saio'].includes(box.type)) writeType(output, box.start + 4, 'free')
  return output
}

const coverUrl = value => {
  if (typeof value !== 'string') return ''
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !url.hostname.endsWith('.novelfmpic.com')) return ''
    return url.href
  } catch {
    return ''
  }
}

export const parsePlayInfo = state => {
  const rows = state?.playInfo?.video_model_datas
  if (!Array.isArray(rows) || !rows.length) throw new Error('No playable chapter')
  const raw = rows[0].video_model
  const model = typeof raw === 'string' ? JSON.parse(raw) : raw
  const list = Array.isArray(model?.video_list) ? model.video_list : model?.video_list ? Object.values(model.video_list) : []
  const variants = list.filter(variant => variant?.main_url).sort((a, b) => {
    const rate = item => Number(item.video_meta?.real_bitrate || item.video_meta?.bitrate) || 0
    return rate(b) - rate(a)
  })
  const variant = variants[0]
  if (!variant) throw new Error('No playable chapter')
  const url = new URL(variant.main_url)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !url.hostname.endsWith('.novelfmvod.com')) throw new Error('Unsupported audio host')
  const encrypt = variant.encrypt_info
  const encrypted = encrypt?.encrypt === true || encrypt?.encryption_method === 'cenc-aes-ctr' || !!encrypt?.spade_a
  const method = String(encrypt?.encryption_method || '')
  if (encrypted && method && method !== 'cenc-aes-ctr') throw new Error('Unsupported audio encryption')
  const spade = String(encrypt?.spade_a || variant.spade_a || '')
  const key = encrypted ? deriveKey(spade) : ''
  if (encrypted && !key) throw new Error('Unsupported audio encryption')
  return {
    url: url.href,
    encrypted,
    method,
    kid: String(encrypt?.kid || ''),
    duration: Number(model.video_duration) || 0,
    size: Number(variant.video_meta?.size || variant.size) || 0,
    key,
    plain: !encrypted && !!state.plain,
  }
}

export const fanqiePlayInfo = async(id, key, signal) => {
  const state = {}
  try {
    await invoke('getMediaSource', [{ id: key, __bookId: id }, '128k'], signal, state)
  } catch (err) {
    // The plugin compares the 2 KB probe length with the full file size. Keep
    // the verified probe and play info even when that size check throws.
    if (!state.playInfo || !state.stream) throw err
  }
  if (!state.playInfo || !state.stream) throw new Error('No verified stream')
  const info = parsePlayInfo(state)
  if (!info.encrypted && !info.plain) throw new Error('Unsupported audio format')
  return info
}

const MAX_AUDIO_BYTES = 150 * 1024 * 1024
export const fanqieAudio = async(id, key, signal) => {
  const info = await fanqiePlayInfo(id, key, signal)
  if (info.size > MAX_AUDIO_BYTES) throw new Error('Audio too large')
  const response = await fetchAudio(info.url, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal })
  const contentType = response.headers.get('content-type') || ''
  const length = Number(response.headers.get('content-length'))
  if (!response.ok || !contentType.startsWith('audio/') || (Number.isFinite(length) && length > MAX_AUDIO_BYTES)) {
    await response.body?.cancel()
    throw new Error('Episode unavailable')
  }
  const buffer = await response.arrayBuffer()
  if (buffer.byteLength > MAX_AUDIO_BYTES || buffer.byteLength < 2048) throw new Error('Invalid audio')
  const bytes = new Uint8Array(buffer)
  if (info.encrypted) return new Blob([decryptCenc(bytes, info.key)], { type: 'audio/mp4' })
  if (!plainAudio(bytes)) throw new Error('Unsupported audio format')
  return new Blob([bytes], { type: 'audio/mp4' })
}

const albumCache = new Map()
export const fanqieAlbum = async(id, signal) => {
  if (!/^\d{5,20}$/.test(id)) throw new Error('Invalid album')
  const cached = albumCache.get(id)
  if (cached?.expires > Date.now()) return cached.value
  const state = {}
  await invoke('getAlbumInfo', [{ id }, 1], signal, state).catch(err => {
    if (!state.directory) throw err
  })
  const directory = state.directory
  if (!freeDirectory(directory)) return null
  const info = directory.book_info
  const chapters = directory.item_data_list.map((item, index) => ({
    key: String(item.item_id),
    title: String(item.title || '').trim() || '第 ' + (index + 1) + ' 集',
    page: 1,
    free: true,
  }))
  const value = { more: false, chapters, author: String(info.anchor || info.author || '') }
  albumCache.set(id, { value, expires: Date.now() + 300000 })
  if (albumCache.size > 32) albumCache.delete(albumCache.keys().next().value)
  return value
}

const CATALOG_TABS = [4, 5, 7]
const CATALOG_URL = 'https://api.novelfm.com/novelfm/bookmall/tab_v2/v1/?aid=3040&update_version_code=1&tab_type='
const CATALOG_UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36'
const catalogCache = new Map()

export const parseCatalog = responses => {
  const books = new Map()
  for (const data of responses) {
    for (const tab of data?.data?.book_tab_infos || []) {
      for (const cell of tab.cells || []) {
        for (const item of cell.books || []) {
          if (!item?.book_id || !item.book_name) continue
          const id = String(item.book_id)
          const existing = books.get(id)
          if (existing) {
            if (!existing.cover) existing.cover = coverUrl(item.audio_thumb_uri || item.thumb_url || item.expand_thumb_url || item.audio_thumb_url_hd)
            continue
          }
          books.set(id, {
            id,
            title: String(item.book_name),
            author: String(item.author || item.anchor || ''),
            cover: coverUrl(item.audio_thumb_uri || item.thumb_url || item.expand_thumb_url || item.audio_thumb_url_hd),
          })
        }
      }
    }
  }
  return Array.from(books.values())
}

export const fanqieCatalog = async(signal, refresh = false) => {
  const cached = catalogCache.get('books')
  if (!refresh && cached?.expires > Date.now()) return cached.books
  const responses = []
  for (let round = 0; round < 4; round++) {
    const results = await Promise.allSettled(CATALOG_TABS.map(tab => requestJson(new URL(CATALOG_URL + tab), { method: 'GET' }, { 'User-Agent': CATALOG_UA }, signal)))
    signal?.throwIfAborted()
    for (const result of results) if (result.status === 'fulfilled') responses.push(result.value)
    if (round > 0 && responses.length && !results.some(result => result.status === 'fulfilled')) break
  }
  if (!responses.length) throw new Error('Fanqie catalog unavailable')
  const books = parseCatalog(responses)
  if (!books.length) throw new Error('Fanqie catalog unavailable')
  catalogCache.set('books', { books, expires: Date.now() + 600000 })
  return books
}

export const fanqieResults = async(term, signal, page, refresh = false) => {
  const catalog = await fanqieCatalog(signal, refresh)
  const needle = String(term || '').trim().toLowerCase()
  const matches = needle ? catalog.filter(item => (item.title + ' ' + item.author).toLowerCase().includes(needle)) : catalog
  const start = (page - 1) * 5
  const checks = await Promise.allSettled(matches.slice(start, start + 5).map(async item => {
    const album = await fanqieAlbum(item.id, signal)
    if (!album) return
    await fanqiePlayInfo(item.id, album.chapters.at(-1).key, signal)
    return { id: 'mf:fq:' + item.id, title: item.title, author: album.author || item.author, cover: item.cover, count: album.chapters.length, verifiedFree: true }
  }))
  signal?.throwIfAborted()
  if (checks.length && checks.every(item => item.status === 'rejected')) throw checks[0].reason
  return { books: checks.flatMap(item => item.status === 'fulfilled' && item.value ? [item.value] : []), more: matches.length > start + 5 }
}
