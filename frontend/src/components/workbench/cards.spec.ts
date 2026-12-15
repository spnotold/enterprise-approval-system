import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick, ref } from 'vue'
import { useNoticeStore } from '@/stores/notice'
import { useActivityCards, useCard } from './cards'

const mocks = vi.hoisted(() => ({ pending: vi.fn(), personal: vi.fn(), list: vi.fn(), changes: vi.fn(), recent: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: {
  tasks: { pending: mocks.pending }, stats: { personal: mocks.personal }, applications: { list: mocks.list },
  notifications: { changes: mocks.changes, list: mocks.recent },
} }))
vi.mock('@/lib/errors', () => ({ errorText: () => '加载失败' }))
const notice = (id: number) => ({ id, applicationId: id + 10, title: '审批', type: 'TASK_ASSIGNED' as const,
  linkPath: null, unreadCount: 1, read: false, content: null, createdAt: '2026-12-15' })

beforeEach(() => {
  vi.resetAllMocks()
  setActivePinia(createPinia())
})

it('新待办使空工作台自动刷新，重复推送不重复请求，离开工作台停止订阅', async () => {
  const store = useNoticeStore()
  const scope = effectScope()
  const cards = scope.run(() => useActivityCards(ref(true), ref(true)))!
  mocks.pending.mockResolvedValueOnce({ total: 0 }).mockResolvedValueOnce({ total: 1 })
  cards.refresh()
  await nextTick()
  expect(cards.pending.data.value?.total).toBe(0)
  store.onEvent(notice(1))
  await nextTick()
  store.onEvent(notice(1))
  await nextTick()
  expect(cards.pending.data.value?.total).toBe(1)
  scope.stop()
  store.onEvent(notice(2))
  await nextTick()
  for (const fn of [mocks.pending, mocks.personal, mocks.list]) expect(fn).toHaveBeenCalledTimes(2)
})

it('补拉合并乱序和窗口重发，普通员工不请求审批人待办', async () => {
  const store = useNoticeStore()
  const scope = effectScope()
  scope.run(() => useActivityCards(ref(false), ref(true)))
  mocks.recent.mockResolvedValue({ records: [notice(15)] })
  await store.fetchRecent()
  const items = Array.from({ length: 12 }, (_, i) => notice(i + 8))
  mocks.changes.mockResolvedValue({ items, unreadCount: 12 })
  await store.catchUp()
  await store.catchUp()
  expect(store.lastAppEvent?.applicationIds).toContain(18)
  expect(store.lastAppEvent?.applicationIds).not.toContain(25)
  expect(store.recent).toHaveLength(8)
  expect(store.recent[0].id).toBe(19)
  expect(mocks.pending).not.toHaveBeenCalled()
  expect(mocks.list).toHaveBeenCalledTimes(1)
  scope.stop()
})

it('较早的响应或失败不会覆盖已刷新的数据', async () => {
  let finish!: (n: number) => void, fail!: () => void
  const slow = new Promise<number>((resolve) => { finish = resolve })
  const broken = new Promise<number>((_, reject) => { fail = reject })
  const card = useCard(vi.fn().mockReturnValueOnce(slow).mockReturnValueOnce(broken).mockResolvedValue(3))
  const first = card.load(), second = card.load()
  finish(1)
  await first
  expect(card.loading.value).toBe(true)
  await card.load()
  fail()
  await second
  expect(card.data.value).toBe(3)
  expect(card.error.value).toBeNull()
  expect(card.loading.value).toBe(false)
})

it('慢列表不丢推送，退出后的旧响应不进入下一次会话', async () => {
  const store = useNoticeStore()
  mocks.recent.mockResolvedValue({ records: [notice(1)] })
  const first = store.fetchRecent()
  store.onEvent(notice(2))
  await first
  expect(store.recent.map((n) => n.id)).toEqual([2, 1])
  mocks.changes.mockResolvedValue({ items: [notice(3)], unreadCount: 3 })
  const pending = store.catchUp()
  store.reset()
  await pending
  expect(store.recent).toEqual([])
  expect(store.unread).toBe(0)
  expect(store.lastAppEvent).toBeNull()
})
