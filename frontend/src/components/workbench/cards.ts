import { ref, shallowRef, watch, type Ref } from 'vue'
import { api } from '@/lib/api'
import { errorText } from '@/lib/errors'
import { useNoticeStore } from '@/stores/notice'

/** 分节独立加载；新通知可能在首次加载或重试期间到达，只有最新请求能更新卡片。 */
export function useCard<T>(fn: () => Promise<T>) {
  const data = shallowRef<T | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  let sequence = 0
  async function load() {
    const request = ++sequence
    loading.value = true
    error.value = null
    try {
      const result = await fn()
      if (request === sequence) data.value = result
    } catch (e) {
      if (request === sequence) error.value = errorText(e, '加载失败')
    } finally {
      if (request === sequence) loading.value = false
    }
  }
  return { data, loading, error, load }
}

export function useActivityCards(canTask: Ref<boolean>, canCreate: Ref<boolean>) {
  const notice = useNoticeStore()
  const pending = useCard(() => api.tasks.pending({ page: 1, size: 5 }))
  const personal = useCard(() => api.stats.personal())
  const mineRecent = useCard(() => api.applications.list({ scope: 'mine', page: 1, size: 5 }))
  function refresh() {
    if (canTask.value) void pending.load()
    if (canCreate.value) {
      void personal.load()
      void mineRecent.load()
    }
  }
  watch(() => notice.lastAppEvent, (event) => { if (event) refresh() })
  return { pending, personal, mineRecent, refresh }
}
