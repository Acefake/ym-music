<template>
  <div v-if="text" ref="container" :class="$style.container">
    <div v-if="loading" :class="$style.message">{{ $t('list__loading') }}</div>
    <div v-else-if="failed" :class="$style.message">
      {{ $t('list__load_failed') }}
      <base-btn @click="search">{{ $t('reui_retry') }}</base-btn>
    </div>
    <div v-else-if="!items.length" :class="$style.message">{{ $t('mv_empty') }}</div>
    <template v-else>
      <div :class="$style.grid">
        <button v-for="item in items" :key="item.id" type="button" :class="$style.item" @click="selected = item">
          <span :class="$style.cover">
            <img :src="item.cover" loading="lazy" alt="" draggable="false">
            <Play :size="32" fill="currentColor" />
            <small>{{ formatPlayTime(item.duration / 1000) }}</small>
          </span>
          <strong :title="item.name">{{ item.name }}</strong>
          <span :class="$style.artist">{{ item.artistName }}</span>
        </button>
      </div>
      <material-pagination :count="total" :limit="pageSize" :page="page" @btn-click="togglePage" />
    </template>
    <MvPlayer v-if="selected" :item="selected" @close="selected = null" />
  </div>
</template>

<script setup>
import { ref, watch, onDeactivated, onBeforeUnmount } from 'vue'
import { Play } from '@lucide/vue'
import { formatPlayTime } from '@common/utils/common'
import { useRouter, useRoute } from '@common/utils/vueRouter'
import { searchVideos, pageSize } from '@renderer/utils/musicSdk/wy/mv'
import MvPlayer from './MvPlayer.vue'

const props = defineProps({
  text: { type: String, default: '' },
  page: { type: Number, default: 1 },
})
const router = useRouter()
const route = useRoute()
const items = ref([])
const total = ref(0)
const loading = ref(false)
const failed = ref(false)
const selected = ref(null)
const container = ref(null)
let sequence = 0
const search = async() => {
  const current = ++sequence
  selected.value = null
  if (!props.text) return
  if (container.value) container.value.scrollTop = 0
  loading.value = true
  failed.value = false
  try {
    const result = await searchVideos(props.text, props.page)
    if (current !== sequence) return
    items.value = result.items
    total.value = result.total
  } catch {
    if (current === sequence) failed.value = true
  } finally {
    if (current === sequence) loading.value = false
  }
}
watch(() => [props.text, props.page], search, { immediate: true })
onDeactivated(() => { selected.value = null })
onBeforeUnmount(() => { sequence++ })
const togglePage = page => {
  void router.replace({ path: route.path, query: { ...route.query, page } })
}
</script>

<style module>
.container { position: absolute; inset: 0; overflow-y: auto; padding: 14px 18px 32px; }
.message { height: 100%; display: flex; gap: 12px; align-items: center; justify-content: center; color: var(--color-650); }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 22px 16px; margin-bottom: 24px; }
.item { min-width: 0; color: var(--color-primary); text-align: left; cursor: pointer; }
.cover { display: grid; position: relative; aspect-ratio: 16/9; border-radius: 10px; overflow: hidden; background: #18181a; color: white; place-items: center; }
.cover img { width: 100%; height: 100%; position: absolute; object-fit: cover; transition: filter .18s; }
.cover svg { opacity: 0; z-index: 1; transition: opacity .18s; }
.item:is(:hover, :focus-visible) img { filter: brightness(.65); }
.item:is(:hover, :focus-visible) svg { opacity: 1; }
.cover small { position: absolute; right: 6px; bottom: 6px; background: #000a; padding: 2px 5px; border-radius: 4px; font-size: 11px; }
.item strong, .artist { display: block; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.item strong { margin-top: 9px; font-weight: 600; font-size: 14px; }
.artist { margin-top: 4px; color: var(--color-650); font-size: 12px; }
</style>
