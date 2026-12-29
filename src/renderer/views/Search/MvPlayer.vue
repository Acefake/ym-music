<template>
  <dialog ref="modal" :class="$style.player" :aria-label="item.name" @cancel.prevent="emit('close')" @keydown.stop>
    <header>
      <strong>{{ item.name }} · {{ item.artistName }}</strong>
      <select v-if="streams.length" :value="stream.quality" :aria-label="$t('mv_quality')" @change="switchQuality">
        <option v-for="entry in streams" :key="entry.quality" :value="entry.quality">{{ entry.quality }}p</option>
      </select>
      <button type="button" :aria-label="$t('close')" @click="emit('close')"><X :size="20" /></button>
    </header>
    <div :class="$style.stage">
      <video
        v-if="stream && !failed" ref="video" :src="stream.url" controls playsinline
        @loadedmetadata="ready" @playing="playing" @error="failed = true"
      />
      <div v-if="failed" :class="$style.notice">
        {{ $t('mv_failed') }}
        <button type="button" @click="load">{{ $t('reui_retry') }}</button>
      </div>
      <span v-else-if="loading" :class="$style.notice">{{ $t('loading') }}</span>
    </div>
  </dialog>
</template>

<script setup>
import { ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { X } from '@lucide/vue'
import { getStreams } from '@renderer/utils/musicSdk/wy/mv'
import { isPlay, playMusicInfo } from '@renderer/store/player/state'
import { volume, isMute } from '@renderer/store/player/volume'
import { play, pause } from '@renderer/core/player/action'

const props = defineProps({ item: { type: Object, required: true } })
const emit = defineEmits(['close'])
const modal = ref(null)
const video = ref(null)
const streams = ref([])
const stream = ref(null)
const loading = ref(true)
const failed = ref(false)
let resumeTrack = null
let position = 0
let autoplay = true
let disposed = false

const load = async() => {
  loading.value = true
  failed.value = false
  stream.value = null
  streams.value = []
  autoplay = true
  try {
    const list = await getStreams(props.item.id)
    if (disposed) return
    streams.value = list
    stream.value = list[0]
  } catch {
    failed.value = true
  }
}
const switchQuality = event => {
  if (video.value) {
    position = video.value.currentTime
    autoplay = !video.value.paused || !!video.value.error
  }
  failed.value = false
  loading.value = true
  stream.value = streams.value[event.target.selectedIndex]
}
const ready = () => {
  const el = video.value
  if (!el) return
  loading.value = false
  if (position) el.currentTime = position
  if (!autoplay) return
  void el.play().catch(err => {
    if (err.name !== 'AbortError' && err.name !== 'NotAllowedError') failed.value = true
  })
}
const playing = () => {
  if (!isPlay.value) return
  resumeTrack = playMusicInfo.musicInfo
  pause()
}
watch(isPlay, active => {
  if (!active) return
  resumeTrack = null
  video.value?.pause()
  autoplay = false
})
watch(video, el => {
  if (!el) return
  el.volume = Math.min(1, Math.max(0, volume.value))
  el.muted = isMute.value
})
onMounted(() => {
  modal.value.showModal()
  void load()
})
onBeforeUnmount(() => {
  disposed = true
  video.value?.pause()
  modal.value.close()
  if (resumeTrack && resumeTrack === playMusicInfo.musicInfo && !isPlay.value) play()
})
</script>

<style module>
.player {
  margin: auto;
  width: min(92vw, 146vh, 1120px);
  padding: 0;
  border: 1px solid #ffffff26;
  border-radius: 16px;
  overflow: hidden;
  background: #18181b;
  color: #f5f5f7;
  -webkit-app-region: no-drag;
}
.player::backdrop { background: #000a; backdrop-filter: blur(14px); }
.player header, .notice { display: flex; align-items: center; gap: 12px; }
.player header { padding: 12px 16px; }
.player strong { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.player button, .player select { display: grid; place-items: center; cursor: pointer; color: inherit; padding: 5px 8px; border-radius: 8px; background: #303035; }
.player button:hover { background: #45454a; }
.stage { position: relative; display: grid; place-items: center; aspect-ratio: 16/9; background: black; }
.stage video { position: absolute; width: 100%; height: 100%; object-fit: contain; }
.notice { position: absolute; }
</style>
