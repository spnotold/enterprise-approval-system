// 未读数与新通知分发：更新“消息” tab 角标，展示可点击的横幅，并广播事件让详情页 / 列表页自行刷新。
import { reactive } from 'vue'
import { api } from '@/lib/api'
import type { NotificationType } from '@/lib/types'
import { NOTICE_TAB_INDEX, openLink } from '@/utils/nav'

/** 新通知事件名：uni.$on(NOTICE_EVENT, (items: IncomingNotice[]) => ...) */
export const NOTICE_EVENT = 'eas:notice'

export interface IncomingNotice {
  id: number
  type: NotificationType
  title: string
  applicationId: number | null
  linkPath: string | null
  read?: boolean // 补拉接口有已读状态，SSE 没有
}

const state = reactive({
  unread: 0,
  banner: null as { item: IncomingNotice; count: number } | null,
  /** 已见过的最大通知 ID，增量拉取的 since */
  lastId: 0,
})

// 多个页面共用一条横幅；替换、关闭和退出时一起清掉计时器。
let bannerTimer: ReturnType<typeof setTimeout> | undefined
function dismissBanner(): void {
  clearTimeout(bannerTimer)
  bannerTimer = undefined
  state.banner = null
}

// 初始化与重置时递增，丢弃上次会话尚未完成的初始化响应。
let generation = 0
const reading = new Map<number, Promise<void>>()

// 增量接口除 id > since 外还会返回最近 60 秒内创建的通知（ID 不按提交顺序），按 ID 去重
const seen = new Set<number>()
const SEEN_LIMIT = 500

function markSeen(id: number): void {
  seen.add(id)
  if (seen.size > SEEN_LIMIT) {
    let drop = seen.size - SEEN_LIMIT
    for (const old of seen) {
      if (drop-- <= 0) break
      seen.delete(old)
    }
  }
  state.lastId = Math.max(state.lastId, id)
}

function applyBadge(): void {
  const n = state.unread
  // 当前页面不是 tab 页时小程序会报错，忽略即可；进入 tab 页时会再次设置
  if (n > 0) {
    uni.setTabBarBadge({ index: NOTICE_TAB_INDEX, text: n > 99 ? '99+' : String(n), fail: () => {} })
  } else {
    uni.removeTabBarBadge({ index: NOTICE_TAB_INDEX, fail: () => {} })
  }
}

export const notice = {
  state,

  applyBadge,
  dismissBanner,

  /** 先跳转，已读写入失败不阻止查看；正在看的申请由页面自行刷新。 */
  async openBanner(currentApplicationId?: number): Promise<void> {
    const item = state.banner?.item
    if (!item) return
    dismissBanner()
    if (!item.applicationId || item.applicationId !== currentApplicationId) openLink(item)
    try {
      await notice.markRead(item.id)
    } catch {
      // 保留未读，仍可从消息中心打开。
    }
  },

  setUnread(n: number): void {
    state.unread = Math.max(0, n)
    if (!state.unread) dismissBanner()
    applyBadge()
  },

  /** 工作台、消息列表和横幅共用同一笔已读请求，避免重复扣减未读数。 */
  markRead(id: number): Promise<void> {
    const pending = reading.get(id)
    if (pending) return pending
    const gen = generation
    const request = api.notifications.markRead(id).then(() => {
      if (gen !== generation) return
      if (state.banner?.item.id === id) dismissBanner()
      notice.setUnread(state.unread - 1)
    }).finally(() => {
      if (reading.get(id) === request) reading.delete(id)
    })
    reading.set(id, request)
    return request
  },

  /** 登录后初始化：记下已有的通知（不再弹出提示）与未读数 */
  async init(): Promise<void> {
    const gen = ++generation
    const [page, cnt] = await Promise.all([
      api.notifications.list({ page: 1, size: 20 }),
      api.notifications.unreadCount(),
    ])
    if (gen !== generation) return
    for (const r of page.records) markSeen(r.id)
    notice.setUnread(cnt.count)
  },

  /** SSE 推送或增量拉取到的通知：按 ID 去重，since 推进到见过的最大 ID */
  receive(items: IncomingNotice[], unreadCount: number): void {
    const fresh = items.filter((i) => !seen.has(i.id)).sort((a, b) => a.id - b.id)
    for (const i of fresh) markSeen(i.id)
    notice.setUnread(unreadCount)
    if (!fresh.length) return
    const unread = fresh.filter((i) => !i.read)
    if (unreadCount > 0 && unread.length) {
      dismissBanner()
      state.banner = { item: unread[unread.length - 1], count: unread.length }
      bannerTimer = setTimeout(dismissBanner, 6000)
    }
    uni.$emit(NOTICE_EVENT, fresh)
  },

  /** 通知列表页加载到的通知视为已见，避免之后被当作新通知弹出 */
  markSeen(ids: number[]): void {
    for (const id of ids) markSeen(id)
  },

  reset(): void {
    generation++
    dismissBanner()
    state.unread = 0
    state.lastId = 0
    reading.clear()
    seen.clear()
    applyBadge()
  },
}
