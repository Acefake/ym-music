import test from 'node:test'
import assert from 'node:assert/strict'
import { browseBooks, getChapters, resolveChapter } from '../src/renderer/utils/books/index.js'

test('album subscription loads all pages and keeps restricted tracks out of playback', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async url => {
    const page = Number(url.split('/').at(-2))
    calls++
    return Response.json({
      ret: 0,
      album: { albumId: 123456, title: 'Test', isPaid: true },
      tracks: {
        maxPageId: 3,
        list: [{
          title: String(page),
          trackId: page,
          isFree: page !== 2,
          playPathAacv224: page === 3 ? 'https://example.org/file' : 'https://vod.xmcdn.com/' + calls,
        }],
      },
    })
  })
  const { books } = await browseBooks('https://www.ximalaya.com/album/123456')
  assert.equal(books[0].id, '123456')
  const chapters = await getChapters('123456')
  assert.deepEqual(chapters.map(item => item.key), ['1', '2', '3'])
  assert.deepEqual(chapters.map(item => item.url), ['https://vod.xmcdn.com/1', '', ''])
  assert.equal(calls, 3)
  await assert.rejects(resolveChapter({ albumId: '123456', key: '2', page: 2 }))
  assert.equal(await resolveChapter({ albumId: '123456', key: '1', page: 1 }, true), 'https://vod.xmcdn.com/4')
})

test('search caches each page separately', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    const page = new URL(url).searchParams.get('page')
    return Response.json({ response: { docs: [{ id: page, title: page, tracks: 2 }], totalPage: 2 } })
  })
  assert.equal((await browseBooks('test')).more, true)
  const last = await browseBooks('test', undefined, 2)
  assert.equal(last.books[0].id, '2')
  assert.equal(last.more, false)
})

test('RSSHub album links use the platform endpoint without forwarding private query parameters', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, 'https://mobile.ximalaya.com/mobile/others/ca/album/track/654321/true/1/200')
    return Response.json({
      ret: 0,
      album: { albumId: 654321, title: 'RSS' },
      tracks: { maxPageId: 1, list: [{ trackId: 1, title: 'Episode' }] },
    })
  })
  const result = await browseBooks('https://rsshub.app/ximalaya/album/654321/all?key=private')
  assert.equal(result.books[0].title, 'RSS')
})

test('Bookan uses its own IDs, reloads HTTPS audio and rejects unrelated media domains', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('https://es.bookan.com.cn/')) return Response.json({ data: { last_page: 1, list: [{ id: 76543, name: 'Book' }] } })
    assert.ok(url.startsWith('https://api.bookan.com.cn/voice/album/units?album_id=76543&'))
    return Response.json({ data: { last_page: 1, list: [
      { id: 12, title: 'Episode', file: 'http://audio.bookan.com.cn/12.m4a' },
      { id: 13, title: 'Invalid', file: 'https://audio.bookan.com.cn.example.org/13.m4a' },
    ] } })
  })
  const result = await browseBooks('Book', undefined, 1, 'bk')
  const albumId = result.books[0].id
  assert.equal(albumId, 'bk-76543')
  const list = await getChapters(albumId)
  assert.equal(list[1].url, '')
  assert.equal(await resolveChapter({ albumId, page: 1, key: '12' }), 'https://audio.bookan.com.cn/12.m4a')
})

test('Lanren never requests a playback address for paid chapters or treats a missing path as playable', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.credentials, 'omit')
    if (url.includes('getAlbumAudios')) return Response.json({ status: 0, list: [
      { audioId: 11, name: 'Free', payType: 0, path: '' },
      { audioId: 12, name: 'Paid', payType: 1, path: 'https://media.lrts.me/12.mp3' },
    ] })
    assert.equal(new URL(url).searchParams.get('sections'), '[11]')
    return Response.json({ status: 1, list: [] })
  })
  const list = await getChapters('lr2-626161')
  assert.deepEqual(list.map(item => [item.key, item.url]), [['11', '']])
  await assert.rejects(resolveChapter({ albumId: 'lr2-626161', page: 1, key: '12' }))
})

test('MusicFree runs async plugin methods with a JSON transport and no Electron access', async () => {
  const { runPlugin } = await import('../src/renderer/utils/books/pluginRuntime.js')
  const code = `module.exports.search = async term => {
    const result = await require('axios').get('https://example.test', { params: { term } })
    return [result.data.title, typeof process, typeof window]
  }`
  const result = await runPlugin(code, 'search', ['北派盗墓笔记'], async config => {
    assert.equal(config.method, 'get')
    return { data: { title: config.params.term } }
  })
  assert.deepEqual(result, ['北派盗墓笔记', 'undefined', 'undefined'])
  await assert.rejects(runPlugin("require('fs')", 'search', []), /Unsupported dependency/)
})

test('MusicFree blocks unapproved hosts, paths, credentials and writes before network access', async t => {
  const { transport } = await import('../src/renderer/utils/books/musicFree.js')
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network access'))
  for (const config of [
    { url: 'https://m.lrts.me/other' },
    { url: 'https://user@m.lrts.me/ajax/getBookInfo' },
    { url: 'https://m.lrts.me/ajax/getBookInfo', method: 'post' },
    { url: 'https://lrts.me.example.org/audio', responseType: 'arraybuffer' },
  ]) await assert.rejects(transport('lr', { method: 'get', ...config }), /Unsupported/)
  assert.equal(fetch.mock.callCount(), 0)
})

test('Lanren plugin checks anonymous paths in a batch and excludes paid and missing tracks', async t => {
  const { checkLanren, pluginUrl } = await import('../src/renderer/utils/books/musicFree.js')
  const book = { id: 'mf:lr:lrts~book~123' }
  const chapters = [1, 2, 3].map(n => ({ key: 'lrts~b~123~' + n + '~1230' + n, locked: n === 3 }))
  let status = 2
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.credentials, 'omit')
    assert.equal(new URL(url).searchParams.get('sections'), '[1,2]')
    return Response.json({ status, list: [{ section: 2, path: 'https://media.lrts.me/2.mp3' }, { section: 3, path: 'https://media.lrts.me/3.mp3' }] })
  })
  await checkLanren(book, { chapters })
  assert.equal(chapters.some(c => c.url), false)
  status = 0
  await checkLanren(book, { chapters })
  assert.deepEqual(chapters.map(c => !!c.url), [false, true, false])
  assert.equal(await pluginUrl({ albumId: book.id, key: chapters[1].key }), chapters[1].url)
})

test('free shelf rejects paid final chapters, missing audio, incomplete and duplicated pages', async t => {
  const { freeShelf } = await import('../src/renderer/utils/books/index.js')
  t.mock.method(globalThis, 'fetch', async url => {
    const [, id, , page] = url.match(/track\/(\d+)\/(true)\/(\d+)/)
    const end = page === '2'
    return Response.json({
      ret: 0, album: { albumId: id, isPaid: id === '86944652' },
      tracks: {
        totalCount: id === '29517321' ? 3 : 2, maxPageId: 2,
        list: [{
          trackId: id === '39284436' ? 1 : Number(page),
          isPaid: end && id === '88063698',
          playUrl64: end && id === '73102793' ? '' : 'https://audio.xmcdn.com/chapter.m4a',
        }],
      },
    })
  })
  const result = await freeShelf(new AbortController().signal)
  assert.deepEqual(result.map(book => book.id), ['83792615'])
})

test('free subscriptions accept album links and IDs, deduplicate and reject scripts', async () => {
  const { parseFeed } = await import('../src/renderer/utils/books/freeSources.js')
  assert.deepEqual(parseFeed({ name: 'Shelf', albums: [83792615, 'https://www.ximalaya.com/album/83792615', 'https://rsshub.app/ximalaya/album/88063698'] }), { name: 'Shelf', albums: ['83792615', '88063698'] })
  assert.throws(() => parseFeed(['javascript:alert(1)']))
  assert.throws(() => parseFeed({ albums: [] }))
})

test('online subscription reads fresh JSON without session credentials', async t => {
  const { onlineFeed } = await import('../src/renderer/utils/books/freeSources.js')
  let n = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    return Response.json({ name: 'List', albums: [10000 + n++] })
  })
  const url = 'https://example.org/books.json'
  assert.deepEqual((await onlineFeed(url)).albums, ['10000'])
  assert.deepEqual((await onlineFeed(url)).albums, ['10001'])
  await assert.rejects(onlineFeed('file:///books.json'))
  await assert.rejects(onlineFeed('https://user@example.org/books.json'))
})

test('GitHub radio subscription accepts only the pinned release and omits cookies', async t => {
  const { syncRadio, plugins } = await import('../src/renderer/utils/books/musicFree.js')
  const release = {
    url: 'https://hebijunge.github.io/musicfree-plugins/plugins/qingting-source.plugin.js',
    sha256: plugins.qt.hash,
    version: plugins.qt.version,
  }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.credentials, 'omit')
    assert.match(url, /sub\/githubio\/radio.json$/)
    return Response.json({ plugins: [release] })
  })
  assert.deepEqual(await syncRadio('qt'), release)
  release.sha256 = 'unexpected'
  await assert.rejects(syncRadio('qt'), /Unsupported plugin release/)
})

test('Qingting excludes an album when the last page requires payment', async t => {
  const { radioAlbum } = await import('../src/renderer/utils/books/radio.js')
  let free = false
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.credentials, 'omit')
    if (!url.includes('/programs')) return Response.json({ data: { program_count: 2, purchase: { fee: 0 } } })
    const page = Number(new URL(url).searchParams.get('curpage'))
    return Response.json({ data: { total: 2, programs: [{ id: page, isfree: page === 1 || free }] } })
  })
  assert.equal(await radioAlbum('mf:qt:123'), null)
  free = true
  assert.deepEqual((await radioAlbum('mf:qt:123')).chapters.map(item => item.key), ['1', '2'])
})

test('Bookan excludes incomplete books and retains plugin IDs for playback', async t => {
  const { radioAlbum } = await import('../src/renderer/utils/books/radio.js')
  let file = ''
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: { total: 1, list: [{ id: 45, file }] } }))
  assert.equal(await radioAlbum('mf:bk:bookan~album~123'), null)
  file = 'https://audio.bookan.com.cn/45.m4a'
  assert.equal((await radioAlbum('mf:bk:bookan~album~123')).chapters[0].key, 'bookan~u~123~45')
})

test('Fanqie requires full free pricing and a unique complete chapter list', async () => {
  const { freeDirectory } = await import('../src/renderer/utils/books/fanqie.js')
  const info = {
    vip_book: '0', total_price: '0', base_price: '0', custom_total_price: '0',
    book_pay_info: JSON.stringify({ 0: { default: { vip_book: 0, base_price: 0, free_ratio: 100 } } }),
  }
  const items = [{ item_id: '1', title: 'A' }, { item_id: '2', title: 'B' }]
  const data = { book_info: info, item_data_list: items }
  assert.equal(freeDirectory(data), true)
  assert.equal(freeDirectory({ ...data, item_data_list: [] }), false)
  assert.equal(freeDirectory({ ...data, item_data_list: [items[0], items[0]] }), false)
  assert.equal(freeDirectory({ ...data, item_data_list: [{ item_id: '1' }] }), false)
  info.vip_book = '1'
  assert.equal(freeDirectory(data), false)
  info.vip_book = '0'
  info.total_price = '1107'
  assert.equal(freeDirectory(data), false)
  info.total_price = '0'
  info.base_price = '339'
  assert.equal(freeDirectory(data), false)
  info.base_price = '0'
  info.book_pay_info = info.book_pay_info.replace('100', '10')
  assert.equal(freeDirectory(data), false)
})

test('Fanqie rejects protected audio even when its header includes mp4a', async () => {
  const { plainAudio } = await import('../src/renderer/utils/books/fanqie.js')
  assert.equal(plainAudio(new TextEncoder().encode('ftyp enca sinf mp4a')), false)
  assert.equal(plainAudio(new TextEncoder().encode('ftyp mp4a')), true)
})

test('Fanqie derives the published spade_a decryption key vector', async () => {
  const { deriveKey } = await import('../src/renderer/utils/books/fanqie.js')
  assert.equal(deriveKey('kLwe9Fm/IvJyvD3sdJU47nSVDMV2vD7yQL45wnOIDMNevxaYmA=='), '5205d688891b4c3ea9bb06e5ad12f28f')
  assert.equal(deriveKey('not-base64'), null)
  assert.equal(deriveKey(''), null)
})

test('Fanqie parses encrypted play info only from approved audio hosts', async () => {
  const { parsePlayInfo } = await import('../src/renderer/utils/books/fanqie.js')
  const spade = 'kLwe9Fm/IvJyvD3sdJU47nSVDMV2vD7yQL45wnOIDMNevxaYmA=='
  const model = {
    video_duration: 20,
    video_list: [{
      main_url: 'https://v13-novelfm.novelfmvod.com/audio/file.mp4',
      video_meta: { size: 1000, real_bitrate: 128000 },
      encrypt_info: { encrypt: true, kid: 'kid', spade_a: spade, encryption_method: 'cenc-aes-ctr' },
    }],
  }
  const info = parsePlayInfo({ playInfo: { video_model_datas: [{ video_model: JSON.stringify(model) }] } })
  assert.equal(info.encrypted, true)
  assert.equal(info.key, '5205d688891b4c3ea9bb06e5ad12f28f')
  assert.equal(info.url, 'https://v13-novelfm.novelfmvod.com/audio/file.mp4')
  assert.throws(() => parsePlayInfo({ playInfo: { video_model_datas: [] } }), /No playable chapter/)
  const unsafe = structuredClone(model)
  unsafe.video_list[0].main_url = 'https://evil.example/file.mp4'
  assert.throws(() => parsePlayInfo({ playInfo: { video_model_datas: [{ video_model: unsafe }] } }), /Unsupported audio host/)
  const wrongMethod = structuredClone(model)
  wrongMethod.video_list[0].encrypt_info.encryption_method = 'custom-drm'
  assert.throws(() => parsePlayInfo({ playInfo: { video_model_datas: [{ video_model: wrongMethod }] } }), /Unsupported audio encryption/)
  const badKey = structuredClone(model)
  badKey.video_list[0].encrypt_info.spade_a = 'broken'
  assert.throws(() => parsePlayInfo({ playInfo: { video_model_datas: [{ video_model: badKey }] } }), /Unsupported audio encryption/)
})

test('Fanqie decrypts CENC AES-CTR samples and removes protection markers', async () => {
  const { decryptCenc } = await import('../src/renderer/utils/books/fanqie.js')
  const { createCipheriv } = await import('node:crypto')
  const keyHex = '5205d688891b4c3ea9bb06e5ad12f28f'
  const key = Buffer.from(keyHex, 'hex')
  const iv8 = Buffer.from('0102030405060708', 'hex')
  const iv16 = Buffer.alloc(16)
  iv8.copy(iv16)
  const plain = Buffer.from('decrypted-aac-sample-payload')
  const cipher = createCipheriv('aes-128-ctr', key, iv16)
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()])
  const box = (type, payload) => {
    const header = Buffer.alloc(8)
    header.writeUInt32BE(8 + payload.length, 0)
    header.write(type, 4, 'latin1')
    return Buffer.concat([header, payload])
  }
  const full = (type, payload) => box(type, Buffer.concat([Buffer.alloc(4), payload]))
  const u32 = value => {
    const buffer = Buffer.alloc(4)
    buffer.writeUInt32BE(value, 0)
    return buffer
  }
  const stsz = full('stsz', Buffer.concat([u32(0), u32(1), u32(plain.length)]))
  const stsc = full('stsc', Buffer.concat([u32(1), u32(1), u32(1), u32(1)]))
  const senc = full('senc', Buffer.concat([u32(1), iv8]))
  const saiz = full('saiz', Buffer.concat([Buffer.from([8]), u32(1)]))
  const sinf = box('sinf', Buffer.alloc(0))
  const entryHeader = Buffer.concat([Buffer.alloc(6), Buffer.from([0, 1]), Buffer.alloc(20)])
  const entry = box('enca', Buffer.concat([entryHeader, sinf]))
  const stsd = full('stsd', Buffer.concat([u32(1), entry]))
  const buildStco = offset => full('stco', Buffer.concat([u32(1), u32(offset)]))
  const build = offset => {
    const stco = buildStco(offset)
    const stbl = box('stbl', Buffer.concat([stsz, stco, stsc, senc, saiz, stsd]))
    return box('moov', box('trak', box('mdia', box('minf', stbl))))
  }
  const moov = build(0)
  const chunkOffset = moov.length + 8
  const output = Buffer.concat([build(chunkOffset), box('mdat', encrypted)])
  assert.equal(output.includes(plain), false)
  const decrypted = Buffer.from(decryptCenc(output, keyHex))
  assert.equal(decrypted.subarray(chunkOffset, chunkOffset + plain.length).toString(), plain.toString())
  assert.equal(decrypted.includes('enca'), false)
  assert.equal(decrypted.includes('sinf'), false)
  assert.equal(decrypted.includes('senc'), false)
  assert.equal(decrypted.includes('saiz'), false)
  assert.throws(() => decryptCenc(output, 'abcd'), /Invalid decryption key/)
})

test('LibriVox queues original MP3s once in track order and rejects foreign identifiers', async t => {
  const { libraryAlbum } = await import('../src/renderer/utils/books/library.js')
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    metadata: { collection: ['librivoxaudio'] },
    files: [
      { source: 'original', name: 'b.mp3', track: '2' },
      { source: 'derivative', name: 'a_64kb.mp3', track: '1' },
      { source: 'original', name: 'a.mp3', track: '1' },
    ],
  }))
  assert.deepEqual((await libraryAlbum('test_librivox')).chapters.map(c => c.key), ['a.mp3', 'b.mp3'])
  await assert.rejects(libraryAlbum('../test_librivox'))
})
