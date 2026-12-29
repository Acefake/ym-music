import { ref } from '@common/utils/vueTools'

interface Bookmark {
  album: { id: string, title: string, author: string, cover: string, verifiedFree?: boolean, count?: number }
  title: string
  key: string
  time: number
  page?: number
}

export const recent = ref<Bookmark | null>(null)
try {
  const saved = JSON.parse(localStorage.getItem('books.recent') ?? 'null') as Bookmark | null
  if (saved?.album?.id && saved.key && Number.isFinite(saved.time)) recent.value = saved
} catch {}

export const recordChapter = (track: LX.Music.MusicInfoLocal, seconds: number, duration: number) => {
  const book = track.meta.audiobook
  if (!book) return
  const time = seconds >= duration - 1 ? 0 : Math.floor(seconds)
  const last = recent.value
  if (last?.key == book.key && last.album.id == book.albumId && last.time == time) return
  recent.value = {
    album: { id: book.albumId, verifiedFree: !!book.freeCount, count: book.freeCount, title: track.meta.albumName, author: track.singer, cover: track.meta.picUrl ?? '' },
    title: track.name,
    key: book.key,
    page: book.page,
    time,
  }
  localStorage.setItem('books.recent', JSON.stringify(recent.value))
}
