import { defineStore } from 'pinia'
import { api } from '@/lib/api'
import type { NoticeEvent, NotificationItem } from '@/lib/types'

const RECENT_SIZE = 8
// 补拉包含最近 60 秒的重复项（最多 100 条），去重范围不能只覆盖展示的 8 条。
const SEEN_SIZE = 200

export const useNoticeStore = defineStore('notice', {
  state: () => ({
    unread: 0,
    recent: [] as NotificationItem[],
    recentLoaded: false,
    generation: 0,
    seenIds: [] as number[],
    /** 一次断线补拉可能涉及多张申请，按批次刷新。 */
    lastAppEvent: null as { applicationIds: number[] } | null,
    /** 最近一次收到推送的时间，列表页可据此提示刷新 */
    lastEventAt: 0,
  }),
  actions: {
    setUnread(n: number) {
      this.unread = Math.max(0, n)
    },
    async fetchUnread() {
      const generation = this.generation, at = this.lastEventAt
      try {
        const r = await api.notifications.unreadCount()
        if (generation === this.generation && at === this.lastEventAt) this.setUnread(r.count)
      } catch {
        // 未读数只是提醒，失败时保持原值
      }
    },
    merge(items: NotificationItem[], notify: boolean) {
      const seen = new Set(this.seenIds)
      const byId = new Map(this.recent.map((n) => [n.id, n]))
      const applications = new Set<number>()
      for (const item of items) {
        if (!seen.has(item.id) && item.applicationId) applications.add(item.applicationId)
        seen.add(item.id)
        // 已读不可逆；慢响应不能把刚刚标记过的通知改回未读。
        byId.set(item.id, { ...item, read: item.read || !!byId.get(item.id)?.read })
      }
      if (notify && seen.size > this.seenIds.length) {
        this.lastEventAt = Math.max(Date.now(), this.lastEventAt + 1)
        if (applications.size) this.lastAppEvent = { applicationIds: [...applications] }
      }
      this.seenIds = [...seen].slice(-SEEN_SIZE)
      this.recent = [...byId.values()].sort((a, b) => b.id - a.id).slice(0, RECENT_SIZE)
    },
    async fetchRecent() {
      const generation = this.generation
      const page = await api.notifications.list({ page: 1, size: RECENT_SIZE })
      if (generation !== this.generation) return []
      this.merge(page.records, this.recentLoaded)
      this.recentLoaded = true
      return this.recent
    },
    async catchUp() {
      const generation = this.generation, at = this.lastEventAt
      try {
        if (!this.recentLoaded) {
          await this.fetchRecent()
          if (generation === this.generation) await this.fetchUnread()
          return
        }
        const since = this.recent.reduce((m, n) => Math.max(m, n.id), 0)
        const r = await api.notifications.changes(since)
        if (generation !== this.generation) return
        if (at === this.lastEventAt) this.setUnread(r.unreadCount)
        this.merge(r.items, true)
      } catch {
        if (generation === this.generation) await this.fetchUnread()
      }
    },
    onEvent(e: NoticeEvent) {
      this.setUnread(e.unreadCount)
      if (this.seenIds.includes(e.id)) return
      this.merge([{
        id: e.id,
        type: e.type,
        title: e.title,
        content: null,
        applicationId: e.applicationId,
        linkPath: e.linkPath,
        read: false,
        createdAt: new Date().toISOString(),
      }], true)
    },
    async markRead(id: number) {
      const generation = this.generation
      await api.notifications.markRead(id)
      if (generation !== this.generation) return
      const item = this.recent.find((n) => n.id === id)
      if (item && !item.read) item.read = true
      await this.fetchUnread()
    },
    async markAllRead() {
      const generation = this.generation
      await api.notifications.markAllRead()
      if (generation !== this.generation) return
      this.recent.forEach((n) => (n.read = true))
      this.setUnread(0)
    },
    reset() {
      this.generation++
      this.lastEventAt = 0
      this.seenIds = []
      this.unread = 0
      this.recent = []
      this.recentLoaded = false
      this.lastAppEvent = null
    },
  },
})

/** 通知点击后的跳转地址：优先 linkPath，其次申请详情 */
export function noticeTarget(n: { linkPath: string | null; applicationId: number | null }): string | null {
  if (n.linkPath && n.linkPath.startsWith('/') && !n.linkPath.startsWith('//')) return n.linkPath
  if (n.applicationId) return `/applications/${n.applicationId}`
  return null
}
