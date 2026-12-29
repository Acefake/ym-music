<template>
  <div :class="$style.page">
    <header>
      <button v-if="album" :aria-label="$t('back')" @click="back"><ArrowLeft :size="19" /></button>
      <div v-if="album" :class="$style.poster">
        <img v-if="album.cover" :src="album.cover" alt="" @error="album.cover = ''">
        <BookOpen v-else :size="30" />
      </div>
      <div>
        <h2>{{ album?.title || $t('books_nav') }}</h2>
        <small v-if="!album && pure">{{ $t('books_free') }} · {{ activeFeed.name || $t('books_featured') }}</small>
        <small v-else>{{ (album ? album.id.startsWith('mf:') : usePlugin) ? 'MusicFree · ' : '' }}{{ $t('books_' + (album ? providerOf(album.id) : source)) }} {{ album?.author }}</small>
        <small v-if="album && chapters.length">{{ $t(album.id.startsWith('mf:bk:') && !album.verifiedFree ? 'books_try' : 'books_available') }} {{ playable.length }} / {{ chapters.length }}</small>
      </div>
      <button v-if="album" :class="{ [$style.current]: subscribed }" :aria-pressed="subscribed" @click="toggleSubscription">{{ $t(subscribed ? 'books_unsubscribe' : 'books_subscribe') }}</button>
      <button v-if="album" :title="$t('books_reverse')" :aria-label="$t('books_reverse')" @click="reverse = !reverse"><ArrowUpDown :size="18" /></button>
      <form v-else @submit.prevent="pure ? runFree() : search()">
        <input v-model="query" :placeholder="$t(pure && activeFeed.radio === 'fq' ? 'books_fq_filter' : pure ? 'books_free_search' : 'books_search')" :aria-label="$t('books_search')" maxlength="300">
        <button :aria-label="$t('search')"><Search :size="17" /></button>
      </form>
    </header>
    <div v-if="!album" :class="$style.providers">
      <button :class="{ [$style.current]: pure }" @click="showFree">{{ $t('books_free') }}</button>
      <button :class="{ [$style.current]: !pure && searched !== null }" @click="selectSource('xm', false)">{{ $t('books_all') }}</button>
      <button :class="{ [$style.current]: searched === null }" @click="showSubscriptions">{{ $t('books_subscriptions') }}</button>
      <button v-if="pure" :aria-expanded="manage" @click="manage = !manage"><Rss :size="15" /> {{ $t('books_feeds') }}</button>
    </div>
    <template v-if="!album && pure">
      <nav>
        <button v-for="feed in options.filter(item => item.radio !== 'fq' || item.id === activeFeed.id)" :key="feed.id" :class="{ [$style.current]: feed.id === activeFeed.id }" @click="choose(feed)">{{ feed.name || $t('books_featured') }}</button>
        <button :title="$t('books_refresh')" :aria-label="$t('books_refresh')" :disabled="busy" @click="runFree(true)"><RefreshCw :size="15" /></button>
      </nav>
      <div v-if="manage" :class="$style.manager" class="scroll">
        <div v-for="feed in options.filter(item => item.radio)" :key="feed.id">
          <button :class="{ [$style.current]: feed.id === activeFeed.id }" @click="choose(feed)">{{ feed.name }}</button>
          <small>GitHub · hebijunge/musicfree-plugins · radio.json</small>
        </div>
        <small>{{ $t('books_fq_note') }}</small>
        <form @submit.prevent="addFeed()">
          <input v-model.trim="address" type="url" required placeholder="https://…/books.json" :aria-label="$t('user_api__btn_import_online')">
          <button :disabled="importing">{{ $t('user_api__btn_import_online') }}</button>
          <button type="button" :disabled="importing" @click="picker.click()">{{ $t('user_api__btn_import') }}</button>
        </form>
        <input ref="picker" hidden type="file" accept=".json" @change="addFeed($event.target.files[0])">
        <small>{{ $t('books_xm') }} · HTTPS / JSON · {"name":"Demo","albums":["83792615","88063698"]}</small>
        <small v-if="importError" role="alert">{{ $t('books_feed_error') }}</small>
        <div v-for="feed in custom" :key="feed.id">
          <button :class="{ [$style.current]: feed.id === activeFeed.id }" @click="choose(feed)">{{ feed.name }} · {{ feed.albums.length }}</button>
          <button @click="removeFeed(feed)">{{ $t('user_api__btn_remove') }}</button>
        </div>
      </div>
    </template>
    <div v-if="!album && !pure && searched !== null" :class="$style.providers">
      <button v-for="id in ['xm', 'lr', 'bk']" :key="id" :aria-pressed="source === id && searched !== null" :class="{ [$style.current]: source === id && searched !== null }" @click="selectSource(id)">{{ $t('books_' + id) }}</button>
      <button :aria-expanded="showFeeds" @click="toggleFeeds"><Rss :size="15" /> {{ $t('books_feeds') }}</button>
    </div>
    <div v-if="showFeeds && !album" :class="$style.feeds">
      <div v-for="(label, i) in ['MusicFree', $t('books_android')]" :key="label">
        <small>{{ label }} {{ feeds[i]?.version }}</small>
        <small v-if="checking || !feeds[i]">{{ checking ? $t('loading') : $t('books_feed_error') }}</small>
        <small v-else-if="i === 1">{{ $t('books_android_only') }}</small>
        <button v-for="entry in feeds[i]?.sources" v-else :key="entry.id" @click="selectSource(entry.id)">{{ $t('books_' + entry.id) }} {{ entry.version }}</button>
      </div>
      <button @click="selectSource('xm', false)">RSSHub · {{ $t('books_route') }}</button>
      <button :disabled="checking" @click="refreshFeeds">{{ $t('reui_retry') }}</button>
    </div>
    <nav v-if="!album && !pure && searched !== null">
      <button :class="{ [$style.current]: searched === '' }" @click="pick('')">{{ $t('books_featured') }}</button>
      <button v-for="term in topics" :key="term" :class="{ [$style.current]: term === searched }" @click="pick(term)">{{ term }}</button>
    </nav>
    <button v-if="!album && recent && (!pure || recent.album.verifiedFree)" :class="$style.resume" @click="open(recent.album, true)">
      <Play :size="16" />{{ $t('books_resume') }} · {{ recent.album.title }} · {{ recent.title }}
    </button>
    <div v-if="album && providerOf(album.id) === 'lr'" :class="$style.alternate">
      <button v-if="edition" :title="edition.title" @click="open(edition, false, true)">
        <img v-if="edition.cover" :src="edition.cover" alt="">
        <Play :size="15" />{{ $t('books_xm') }} · {{ edition.author }} · {{ $t('books_available') }} {{ edition.available }}/{{ edition.total }}
      </button>
      <button @click="findOther">{{ $t('books_other') }}</button>
      <button @click="showFree">{{ $t('books_free') }}</button>
    </div>
    <button v-if="album && providerOf(album.id) === 'xm' && chapters.length > playable.length" :class="$style.alternate" @click="showFree">{{ $t('books_free') }}</button>
    <p v-if="busy">{{ $t('loading') }}</p>
    <p v-if="album && !busy && !failed && !playable.length">{{ $t('books_lr_empty') }}</p>
    <button v-if="failed" @click="album ? open(album) : pure ? runFree(true) : search()">{{ $t('books_error') }} · {{ $t('reui_retry') }}</button>
    <div v-else-if="!busy && album" class="scroll" :class="$style.chapters">
      <button v-for="item in ordered" :key="item.key" :disabled="!eligible(item) || resolving" :class="{ [$style.current]: current?.albumId === album.id && current.key === item.key }" @click="startChapter(item)">
        <Play v-if="eligible(item)" :size="14" /><LockKeyhole v-else-if="item.locked" :size="14" /><CircleOff v-else :size="14" />{{ item.title }}
        <small v-if="item.unavailable">{{ $t('books_unavailable') }} · {{ $t('reui_retry') }}</small>
        <small v-else-if="!eligible(item)">{{ $t(item.locked ? 'books_locked' : 'books_unavailable') }}</small>
      </button>
    </div>
    <div v-else-if="!busy && books.length" class="scroll" :class="$style.grid">
      <button v-for="book in books" :key="book.id" :title="book.title" @click="open(book)">
        <div :class="$style.poster">
          <img v-if="book.cover" loading="lazy" :src="book.cover" alt="" @error="book.cover = ''">
          <BookOpen v-else :size="42" />
        </div>
        <strong>{{ book.title }}</strong>
        <small v-if="pure">{{ $t('books_free') }} · {{ book.count }}</small>
        <small>{{ $t('books_' + providerOf(book.id)) }} · {{ book.author }}</small>
        <small v-if="providerOf(book.id) === 'lr'">{{ $t('books_catalog') }}</small>
        <small v-if="book.paid">{{ $t('books_paid') }}</small>
      </button>
    </div>
    <p v-else-if="!busy">{{ $t('books_empty') }}</p>
    <button v-if="!album && (pure || searched) && more && !busy && !failed" :disabled="appending" @click="loadMore">{{ $t(appending ? 'loading' : appendFailed ? 'reui_retry' : 'artist_more') }}</button>
    <button v-if="album && moreChapters" :disabled="chapterLoading" @click="appendChapters">{{ $t(chapterLoading ? 'loading' : 'artist_more') }}</button>
    <small v-if="resolving">{{ $t('loading') }}</small>
    <small v-if="unavailable">{{ $t('books_unavailable') }}</small>
  </div>
</template>

<script setup>
import { ArrowLeft, ArrowUpDown, BookOpen, CircleOff, LockKeyhole, Play, RefreshCw, Rss, Search } from '@lucide/vue'
import { ref, computed, onBeforeUnmount } from '@common/utils/vueTools'
import { LIST_IDS } from '@common/constants'
import { playList, togglePlay, play } from '@renderer/core/player'
import { playMusicInfo } from '@renderer/store/player/state'
import { setTempList } from '@renderer/store/list/action'
import { browseBooks, findEdition, loadAlbum, resolveChapter } from '@renderer/utils/books'
import { freeResults, onlineFeed, parseFeed } from '@renderer/utils/books/freeSources'
import { checkFeeds, providerOf } from '@renderer/utils/books/providers'
import { recent } from '@renderer/utils/books/progress'

const source = ref('xm')
const showFeeds = ref(false)
const feeds = ref([])
const checking = ref(false)
const refreshFeeds = async() => {
  checking.value = true
  try {
    feeds.value = await checkFeeds(AbortSignal.timeout(12000))
  } finally {
    checking.value = false
  }
}
const toggleFeeds = () => {
  showFeeds.value = !showFeeds.value
  if (showFeeds.value && !feeds.value.length && !checking.value) void refreshFeeds()
}
const usePlugin = ref(false)
const activeSource = computed(() => usePlugin.value ? 'mf:' + source.value : source.value)
const selectSource = (id, plugin = true) => {
  showFeeds.value = false
  usePlugin.value = plugin
  source.value = id
  if (/^https?:/.test(query.value)) query.value = ''
  search()
}
const topics = ['鬼吹灯', '玄幻小说', '悬疑推理', '都市小说', '历史故事', '科幻小说', '武侠小说', '言情小说', '评书', '相声', '儿童故事', '经典名著']
const query = ref('')
const searched = ref('')
const freeTab = Symbol('free')
const pure = computed(() => searched.value === freeTab)
const manage = ref(false)
const picker = ref(null)
const address = ref('')
const importing = ref(false)
const importError = ref(false)
const custom = ref([])
try {
  const saved = JSON.parse(localStorage.getItem('books.freeSources') ?? '[]')
  custom.value = saved.map(feed => ({ ...parseFeed(feed), id: feed.id, address: feed.address }))
} catch {}
const options = computed(() => [
  { id: 'github-qt', name: '蜻蜓 FM', radio: 'qt' },
  { id: 'github-bk', name: '博看听书', radio: 'bk' },
  { id: 'library', name: 'LibriVox' },
  { id: 'github-fq', name: '番茄畅听', radio: 'fq' },
  { id: 'featured' },
  ...custom.value,
  ...['盗墓探险', '悬疑推理', '玄幻小说', '武侠小说', '历史故事', '评书', '儿童故事'].map(name => ({ id: name, name, topic: name + ' 免费 完结' })),
])
const activeId = ref(localStorage.getItem('books.freeActive'))
const activeFeed = computed(() => options.value.find(item => item.id === activeId.value) ?? options.value[0])
const saveFeeds = () => { localStorage.setItem('books.freeSources', JSON.stringify(custom.value)) }
let freeTerm = ''
const runFree = (refresh = false) => {
  const feed = activeFeed.value
  freeTerm = query.value.trim()
  more.value = false
  appendFailed.value = false
  books.value = []
  void load(async signal => {
    if (refresh && feed.address) {
      const next = await onlineFeed(feed.address, signal)
      if (signal.aborted) return
      Object.assign(feed, next)
      saveFeeds()
    }
    const result = await freeResults(feed, freeTerm, signal, 1, refresh)
    if (signal.aborted) return
    books.value = result.books
    more.value = result.more
    page = 1
  })
}
const showFree = () => {
  album.value = null
  chapters.value = []
  showFeeds.value = moreChapters.value = unavailable.value = false
  query.value = ''
  searched.value = freeTab
  runFree()
}
const choose = feed => {
  activeId.value = feed.id
  localStorage.setItem('books.freeActive', feed.id)
  showFree()
}
const addFeed = async file => {
  importing.value = true
  importError.value = false
  try {
    const data = file ? parseFeed(JSON.parse(await file.text()), file.name) : await onlineFeed(address.value, AbortSignal.timeout(12000))
    const old = options.value.find(item => item.albums && (data.address ? data.address === item.address : !item.address && data.name === item.name))
    const feed = { ...data, id: old?.id ?? globalThis.crypto.randomUUID() }
    custom.value = [feed, ...custom.value.filter(item => item.id !== feed.id)]
    saveFeeds()
    address.value = ''
    if (pure.value && !album.value) choose(feed)
  } catch {
    importError.value = true
  } finally {
    if (picker.value) picker.value.value = ''
    importing.value = false
  }
}
const removeFeed = feed => {
  const active = feed.id === activeFeed.value.id
  custom.value = custom.value.filter(item => item.id !== feed.id)
  saveFeeds()
  if (active) choose(options.value[0])
}
const pick = term => {
  query.value = term
  search()
}
const books = ref([])
const album = ref(null)
const chapters = ref([])
const eligible = item => !item.locked && (!!item.url || item.free || album.value?.id.startsWith('mf:bk:'))
const playable = computed(() => chapters.value.filter(eligible))
const chapterPage = ref(1)
const moreChapters = ref(false)
const chapterLoading = ref(false)
const resolving = ref(false)
const appendChapters = async() => {
  const controller = request
  if (!controller || chapterLoading.value) return
  chapterLoading.value = true
  try {
    const result = await loadAlbum(album.value, AbortSignal.any([controller.signal, AbortSignal.timeout(18000)]), chapterPage.value + 1)
    if (request !== controller) return
    const known = new Set(chapters.value.map(item => item.key))
    const extra = result.chapters.filter(item => !known.has(item.key))
    chapters.value.push(...extra)
    moreChapters.value = result.more && extra.length > 0
    chapterPage.value++
  } catch {
    if (request === controller) unavailable.value = true
  } finally {
    chapterLoading.value = false
  }
}
const subscriptions = ref([])
try {
  const saved = JSON.parse(localStorage.getItem('books.subscriptions') ?? '[]')
  if (Array.isArray(saved)) subscriptions.value = saved
} catch {}
const subscribed = computed(() => subscriptions.value.some(item => item.id === album.value?.id))
const toggleSubscription = () => {
  if (subscribed.value) subscriptions.value = subscriptions.value.filter(item => item.id !== album.value.id)
  else subscriptions.value.unshift(album.value)
  localStorage.setItem('books.subscriptions', JSON.stringify(subscriptions.value))
}
const showSubscriptions = () => {
  showFeeds.value = false
  more.value = false
  request?.abort()
  request = null
  busy.value = failed.value = false
  searched.value = null
  query.value = ''
  books.value = subscriptions.value
}
const current = computed(() => playMusicInfo.musicInfo?.meta?.audiobook)
const busy = ref(false)
const failed = ref(false)
const reverse = ref(false)
const unavailable = ref(false)
const ordered = computed(() => reverse.value ? [...chapters.value].reverse() : chapters.value)
let request
const load = async(task) => {
  request?.abort()
  const controller = new AbortController()
  request = controller
  const timer = setTimeout(() => { controller.abort() }, 60000)
  busy.value = true
  failed.value = false
  try {
    await task(controller.signal)
  } catch {
    if (request === controller) failed.value = true
  } finally {
    clearTimeout(timer)
    if (request === controller) busy.value = false
  }
}
const more = ref(false)
const appending = ref(false)
const appendFailed = ref(false)
let page = 1
const loadMore = async() => {
  const controller = request
  if (!controller || appending.value) return
  appending.value = true
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    const result = pure.value
      ? await freeResults(activeFeed.value, freeTerm, signal, page + 1)
      : await browseBooks(searched.value, signal, page + 1, activeSource.value)
    if (request !== controller) return
    const ids = new Set(books.value.map(book => book.id))
    books.value.push(...result.books.filter(book => !ids.has(book.id)))
    more.value = result.more
    page++
    appendFailed.value = false
  } catch {
    if (request === controller) appendFailed.value = true
  } finally {
    appending.value = false
  }
}
const search = () => {
  const term = query.value.trim()
  if (/^https?:\/\/(?:m|www)\.(?:lrts\.me|lanrentingshu\.com)\//.test(term)) source.value = 'lr'
  if (/^https?:\/\/[^/]+\/(?:ximalaya\/)?album\/\d+/.test(term) && !term.includes('lrts.me/') && !term.includes('lanrentingshu.com/')) source.value = 'xm'
  if (/^https?:/.test(term)) usePlugin.value = false
  searched.value = term
  void load(async signal => {
    const results = await browseBooks(term, signal, 1, activeSource.value)
    if (signal.aborted) return
    books.value = results.books
    more.value = results.more
    appendFailed.value = false
    page = 1
  })
}
const edition = ref(null)
const shortTitle = title => title.split(/[|丨【（]/)[0].trim()
const open = (book, resume = false, autoplay = false) => {
  edition.value = null
  chapters.value = []
  moreChapters.value = false
  unavailable.value = false
  album.value = book
  reverse.value = false
  void load(async signal => {
    const result = await loadAlbum(book, signal, resume && recent.value?.page ? recent.value.page : 1)
    if (signal.aborted) return
    if (book.verifiedFree && (result.chapters.length !== book.count || result.chapters.some(item => (!item.url && !item.free) || item.paid || item.locked))) {
      books.value = books.value.filter(item => item.id !== book.id)
      throw new Error('Album access changed')
    }
    chapters.value = result.chapters
    moreChapters.value = result.more
    chapterPage.value = result.chapters[0]?.page ?? 1
    if (providerOf(book.id) === 'lr' && !playable.value.length) {
      void findEdition(shortTitle(book.title), AbortSignal.any([signal, AbortSignal.timeout(15000)])).then(match => {
        if (!signal.aborted) edition.value = match
      }).catch(() => {})
    }
    if (autoplay && playable.value.length) await startChapter(playable.value[0])
    if (resume) {
      for (const chapter of chapters.value) {
        if (chapter.key !== recent.value.key) continue
        await startChapter(chapter, true)
        break
      }
    }
  })
}
const startChapter = async(item, resume = false) => {
  if (!eligible(item) || resolving.value) return
  const book = album.value
  unavailable.value = false
  if (current.value?.albumId === book.id && current.value.key === item.key) {
    if (resume) play()
    else togglePlay()
    return
  }
  const prefix = 'book_' + providerOf(book.id) + '_'
  const index = playable.value.indexOf(item)
  const tracks = playable.value.map(chapter => {
    const id = prefix + book.id + '_' + chapter.key
    return {
      id,
      name: chapter.title,
      singer: book.author,
      source: 'local',
      interval: null,
      meta: {
        songId: id,
        albumName: book.title,
        picUrl: book.cover,
        filePath: '',
        ext: '',
        audiobook: { albumId: book.id, freeCount: book.verifiedFree ? book.count : undefined, key: chapter.key, page: chapter.page },
      },
    }
  })
  const saved = recent.value
  const controller = request
  resolving.value = true
  try {
    item.unavailable = false
    if (book.id.startsWith('mf:')) await resolveChapter(tracks[index].meta.audiobook)
    if (request !== controller) return
    await setTempList(prefix + book.id, tracks)
    playList(LIST_IDS.TEMP, index)
    if (saved?.album.id === book.id && saved.key === item.key && saved.time > 0) {
      window.app_event.setProgress(saved.time)
    }
  } catch {
    if (request === controller) item.unavailable = true
  } finally {
    resolving.value = false
  }
}
const findOther = () => {
  const title = shortTitle(album.value.title)
  back()
  query.value = title
  selectSource('xm')
}
const back = () => {
  request?.abort()
  request = null
  album.value = null
  unavailable.value = false
  busy.value = failed.value = unavailable.value = false
  chapters.value = []
  if (searched.value === null) showSubscriptions()
  else if (!books.value.length) {
    if (pure.value) runFree(true)
    else search()
  } else request = new AbortController()
}
onBeforeUnmount(() => request?.abort())
showFree()
</script>

<style lang="less" module>
.page {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  padding: 14px 12px 82px;
  gap: 14px;
  button {
    background: transparent;
    color: inherit;
    border: 0;
    border-radius: 10px;
    padding: 9px;
    cursor: pointer;
    text-align: left;
    &:hover { background: var(--rail-hover, var(--color-primary-alpha-900)); }
  }
  header, form, .resume, .chapters button { display: flex; align-items: center; gap: 12px; }
  nav { display: flex; gap: 4px; overflow-x: auto; flex: none; white-space: nowrap; }
  header > .poster { width: 84px; flex: none; }
  header > button { flex: none; }
  header > div { flex: 1; min-width: 0; }
  h2, strong, small { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  h2 { font-size: 21px; margin-bottom: 5px; }
  small { opacity: .66; font-size: 12px; }
  svg { flex: none; }
  form {
    border: var(--divider);
    border-radius: 20px;
    padding-left: 14px;
    input { width: clamp(100px, 22vw, 310px); background: transparent; color: inherit; border: none; }
  }
}
.page .alternate {
  display: flex;
  align-items: center;
  color: var(--moss-action);
  button { display: flex; gap: 8px; align-items: center; }
  button:first-child:not(:only-child) { background: var(--rail-selected, var(--color-primary-alpha-900)); }
  img { width: 32px; height: 32px; border-radius: 5px; }
}
.providers {
  display: flex;
  gap: 6px;
  align-items: center;
  button:last-child { margin-left: auto; display: flex; align-items: center; gap: 6px; }
}
.manager {
  max-height: 180px;
  overflow-y: auto;
  flex: none;
  padding: 8px 12px;
  border-radius: 12px;
  background: var(--rail-hover, var(--color-primary-alpha-900));
  form input { flex: 1; min-width: 0; }
  small { margin: 8px; user-select: text; }
  > div { display: flex; justify-content: space-between; }
}
.feeds {
  display: grid;
  gap: 6px;
  grid-template-columns: 1fr auto;
  > div, > small { grid-column: 1; }
  > div { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  > div button { font-size: 12px; padding: 4px; }
  > button { grid-area: 1 / 2 / 4; }
}
.poster {
  display: grid;
  place-items: center;
  aspect-ratio: 1;
  overflow: hidden;
  background: var(--rail-selected, var(--color-primary-alpha-900));
  border-radius: 10px;
  box-shadow: 0 3px 10px #0001;
  img { width: 100%; height: 100%; object-fit: cover; }
}
.grid, .chapters { flex: 1; min-height: 0; overflow-y: auto; }
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(138px, 1fr));
  gap: 10px;
  align-content: start;
  button { min-width: 0; }

  strong { margin: 9px 0 5px; }
}
.chapters button {
  width: 100%;
  padding: 12px;
  small { margin-left: auto; flex: none; }
  &:disabled { cursor: default; opacity: .6; background: transparent; }
}
.page .current, .page .resume { color: var(--moss-action); background: var(--rail-selected, var(--color-primary-alpha-900)); }
</style>
