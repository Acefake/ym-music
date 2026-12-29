import { httpFetch } from '../../request'

export const pageSize = 24

const request = async(path) => {
  const { body } = await httpFetch('https://music.163.com/api/' + path, {
    method: 'get',
    headers: { Referer: 'https://music.163.com/' },
    timeout: 10000,
  }).promise
  if (body?.code !== 200) throw new Error('MV request failed')
  return body
}

const mediaUrl = (value) => {
  const url = new URL(value)
  if (!/^https?:$/.test(url.protocol) || !/\.(126\.net|163\.com)$/.test(url.hostname)) throw new Error('Invalid MV URL')
  url.protocol = 'https:'
  return url.href
}

export const searchVideos = async(text, page) => {
  const params = new URLSearchParams({ s: text, type: '1004', limit: pageSize, offset: (page - 1) * pageSize })
  const { result } = await request('cloudsearch/pc?' + params.toString())
  if (!result) throw new Error('Invalid MV results')
  return {
    total: result.mvCount ?? 0,
    items: (result.mvs ?? []).map(({ id, name, artistName, duration, cover }) => ({
      id, name, artistName, duration, cover: cover?.replace(/^http:/, 'https:'),
    })),
  }
}

export const getStreams = async(id) => {
  const { data } = await request('mv/detail?id=' + encodeURIComponent(id))
  const streams = []
  for (const [quality, url] of Object.entries(data?.brs ?? {})) {
    if (!/^\d+$/.test(quality)) continue
    try {
      streams.push({ quality: Number(quality), url: mediaUrl(url) })
    } catch { continue }
  }
  if (!streams.length) throw new Error('No playable MV stream')
  return streams.sort((a, b) => b.quality - a.quality)
}
