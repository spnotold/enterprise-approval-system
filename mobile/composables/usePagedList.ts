// 分页列表：下拉刷新（onPullDownRefresh）+ 触底加载（onReachBottom）。
import { computed, ref, shallowRef } from 'vue'
import type { PageResponse } from '@/lib/types'
import { showError } from '@/utils/feedback'

export function usePagedList<T>(fetcher: (page: number, size: number) => Promise<PageResponse<T>>, size = 10) {
  const items = shallowRef<T[]>([])
  const page = ref(0)
  const total = ref(0)
  const loading = ref(false)
  const finished = ref(false)
  const loaded = ref(false)
  const failed = ref(false)
  let seq = 0
  let requestedPage = 1
  let filterKey = ''

  async function fetchPage(target: number, replace: boolean): Promise<void> {
    const my = ++seq
    requestedPage = target
    loading.value = true
    failed.value = false
    try {
      // 通知刷新保留已加载（含正在加载）的页数；服务端单次最多返回 100 条。
      const limit = target * size
      const batch = replace ? Math.min(limit, 100) : size
      let rows: T[] = replace ? [] : items.value
      for (let p = replace ? 1 : target; ; p++) {
        const r = await fetcher(p, batch)
        if (my !== seq) return // 已有更新的请求
        rows = rows.concat(r.records)
        if (rows.length < limit && rows.length < r.total && r.records.length === batch) continue
        items.value = rows.slice(0, limit)
        page.value = requestedPage = Math.max(1, Math.ceil(items.value.length / size))
        total.value = r.total
        finished.value = items.value.length >= r.total
        loaded.value = true
        break
      }
    } catch (e) {
      if (my !== seq) return
      failed.value = true
      showError(e)
    } finally {
      if (my === seq) loading.value = false
    }
  }

  /** 切换查询时立即清空旧行，避免在新标签下展示、操作旧数据。同一查询刷新则保留已有内容。 */
  async function reload(key = ''): Promise<void> {
    if (key !== filterKey) {
      filterKey = key
      items.value = []
      page.value = total.value = 0
      loaded.value = false
    }
    finished.value = false
    await fetchPage(1, true)
    uni.stopPullDownRefresh()
  }

  function refresh(): Promise<void> {
    return fetchPage(requestedPage, true)
  }

  async function loadMore(): Promise<void> {
    if (loading.value || finished.value) return
    await fetchPage(page.value + 1, false)
  }

  /** 供 uni-load-more 使用 */
  const moreStatus = computed(() => (loading.value ? 'loading' : finished.value ? 'noMore' : 'more'))

  return { items, page, total, loading, finished, loaded, failed, reload, refresh, loadMore, moreStatus }
}
