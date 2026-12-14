import test from 'node:test'
import assert from 'node:assert/strict'
import { loadTs } from './loadTs.mjs'

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const tick = () => new Promise(resolve => setImmediate(resolve))
const item = id => ({ id, title: `通知 ${id}`, type: 'SYSTEM', applicationId: null, linkPath: null })

function harness() {
  const lists = [], counts = [], changes = [], tickets = [], sources = [], toasts = [], events = [], timers = new Set()
  const reads = [], links = [], expiry = new Map()
  const api = {
    notifications: {
      markRead: id => { const pending = deferred(); reads.push({ ...pending, id }); return pending.promise },
      list: () => { const pending = deferred(); lists.push(pending); return pending.promise },
      unreadCount: () => { const pending = deferred(); counts.push(pending); return pending.promise },
      changes: since => { const pending = deferred(); changes.push({ ...pending, since }); return pending.promise },
    },
    auth: { sseTicket: () => { const pending = deferred(); tickets.push(pending); return pending.promise } },
  }
  const uni = { setTabBarBadge() {}, removeTabBarBadge() {}, showToast: o => toasts.push(o), $emit: (...args) => events.push(args) }
  const stubs = { vue: { reactive: s => s }, '@/lib/api': { api }, '@/utils/nav': { NOTICE_TAB_INDEX: 2, openLink: n => links.push(n.applicationId) }, '@/lib/config': { API_BASE: '/api' } }
  const { notice } = loadTs('stores/notice.ts', stubs, {
    uni, setTimeout: fn => { expiry.set(fn, fn); return fn }, clearTimeout: id => expiry.delete(id),
  })
  class EventSource {
    constructor(url) { this.url = url; this.listeners = {}; sources.push(this) }
    addEventListener(event, callback) { this.listeners[event] = callback }
    close() { this.closed = true }
    emit(event, data) { this.listeners[event]?.({ data: JSON.stringify(data) }) }
  }
  const { realtime } = loadTs('stores/realtime.ts', { ...stubs, './notice': { notice } }, {
    EventSource, setInterval: fn => { timers.add(fn); return fn }, clearInterval: fn => timers.delete(fn),
    setTimeout: fn => { timers.add(fn); return fn }, clearTimeout: fn => timers.delete(fn),
  })
  const init = (index, id, unread) => { lists[index].resolve({ records: [item(id)] }); counts[index].resolve({ count: unread }) }
  return { notice, realtime, lists, counts, changes, tickets, sources, toasts, events, timers, init, reads, links, expiry }
}

test('通知初始化请求晚到：退出并启动新账号后不覆盖未读数、游标或去重集合', async () => {
  const h = harness()
  h.realtime.start()
  h.realtime.stop(); h.realtime.start()
  h.init(1, 20, 2); await tick()
  h.changes[0].resolve({ items: [], unreadCount: 2 }); await tick()
  h.init(0, 100, 99); await tick()
  assert.equal(h.notice.state.unread, 2)
  assert.equal(h.notice.state.lastId, 20)
  assert.equal(h.changes.length, 1)
  assert.equal(h.toasts.length, 0)
  h.notice.receive([item(100)], 3)
  assert.equal(h.notice.state.banner?.item.id, 100) // 旧初始化没有污染新会话的去重集合
  h.realtime.stop()
})

test('旧账号增量请求晚到：不改新账号未读数、不弹提示、不广播事件', async () => {
  const h = harness()
  h.realtime.start(); h.init(0, 10, 1); await tick()
  assert.equal(h.changes.length, 1)
  h.realtime.stop(); h.realtime.start(); h.init(1, 20, 2); await tick()
  assert.equal(h.changes.length, 2) // 旧在途请求不阻塞新账号轮询
  h.changes[0].resolve({ items: [item(100)], unreadCount: 99 }); await tick()
  assert.equal(h.notice.state.unread, 2)
  assert.equal(h.notice.state.lastId, 20)
  assert.equal(h.toasts.length, 0)
  assert.equal(h.notice.state.banner, null)
  assert.equal(h.events.length, 0)
  const pending = h.realtime.pull()
  assert.equal(h.changes.length, 2) // 旧请求 finally 不释放新请求的 polling 标记
  await pending
  h.changes[1].resolve({ items: [item(21)], unreadCount: 3 }); await tick()
  assert.equal(h.notice.state.unread, 3)
  assert.equal(h.notice.state.banner?.item.id, 21)
  assert.equal(h.events.length, 1)
  h.realtime.stop()
})

test('旧 SSE 票据晚到或失败不建立旧连接、不关闭新连接或安排重试', async () => {
  for (const success of [true, false]) {
    const h = harness()
    h.realtime.start(); h.init(0, 10, 1); await tick()
    h.realtime.stop(); h.realtime.start(); h.init(1, 20, 2); await tick()
    h.tickets[1].resolve({ ticket: 'B' }); await tick()
    if (success) h.tickets[0].resolve({ ticket: 'A' })
    else h.tickets[0].reject(new Error('旧连接失败'))
    await tick()
    assert.equal(h.sources.length, 1)
    assert.match(h.sources[0].url, /ticket=B$/)
    assert.equal(h.sources[0].closed, undefined)
    assert.equal(h.timers.size, 1)
    h.realtime.stop()
  }
})

test('已关闭的旧 SSE 连接晚到通知不能弹出提示或改变未读数', async () => {
  const h = harness()
  h.realtime.start(); h.init(0, 10, 1); await tick()
  h.tickets[0].resolve({ ticket: 'A' }); await tick()
  const oldSource = h.sources[0]
  h.realtime.stop(); h.realtime.start(); h.init(1, 20, 2); await tick()
  oldSource.emit('notification', { ...item(100), unreadCount: 99 })
  oldSource.emit('open')
  assert.equal(h.notice.state.unread, 2)
  assert.equal(h.notice.state.lastId, 20)
  assert.equal(h.toasts.length, 0)
  assert.equal(h.notice.state.banner, null)
  assert.equal(h.events.length, 0)
  assert.equal(h.changes.length, 2)
  h.realtime.stop()
})

test('新通知横幅只出现一次，点最新一条打开关联申请并标记已读', async () => {
  const h = harness()
  const latest = { ...item(2), applicationId: 17 }
  h.notice.receive([latest, item(1)], 2)
  assert.equal(h.notice.state.banner?.item.id, 2)
  assert.equal(h.notice.state.banner.count, 2)
  assert.equal(h.toasts.length, 0)
  const pending = h.notice.openBanner()
  h.notice.openBanner()
  assert.equal(h.notice.state.banner, null)
  assert.deepEqual(h.links, [17])
  assert.deepEqual(h.reads.map(r => r.id), [2])
  h.reads[0].resolve(); await pending
  assert.equal(h.notice.state.unread, 1)
  h.notice.receive([latest], 1)
  assert.equal(h.notice.state.banner, null)
  assert.equal(h.events.length, 1)
})

test('关闭、到时收起均保留未读；换账号后旧已读请求不扣新账号的角标', async () => {
  const h = harness()
  h.notice.receive([item(1)], 1)
  h.notice.dismissBanner()
  assert.equal(h.expiry.size, 0)
  h.notice.receive([item(2)], 2)
  h.notice.receive([item(3)], 3)
  assert.equal(h.expiry.size, 1)
  for (const fn of h.expiry.values()) fn()
  assert.equal(h.notice.state.banner, null)
  assert.equal(h.notice.state.unread, 3)
  assert.equal(h.reads.length, 0)
  h.notice.receive([{ ...item(4), applicationId: 17 }], 4)
  const pending = h.notice.openBanner(17)
  assert.deepEqual(h.links, []) // 已经在看这张单，不重复压栈
  h.notice.receive([item(5)], 5)
  h.notice.reset()
  assert.equal(h.notice.state.banner, null)
  assert.equal(h.expiry.size, 0)
  h.notice.setUnread(8)
  h.reads[0].resolve(); await pending
  assert.equal(h.notice.state.unread, 8)
})

test('已读的补拉记录不弹横幅，标记已读失败不阻止查看详情', async () => {
  const h = harness()
  h.notice.receive([{ ...item(1), read: true }], 0)
  assert.equal(h.notice.state.banner, null)
  h.notice.receive([{ ...item(2), applicationId: 9 }], 1)
  const pending = h.notice.openBanner()
  h.reads[0].reject(new Error('离线')); await pending
  assert.deepEqual(h.links, [9])
  assert.equal(h.notice.state.unread, 1)
})

test('冷启动与回到前台重叠时只申请一次票据，只建立一条通知连接', async () => {
  const h = harness()
  h.realtime.start()
  h.realtime.onAppShow()
  h.init(0, 10, 1); await tick()
  h.realtime.onAppShow(); await tick()
  assert.equal(h.tickets.length, 1)
  h.tickets[0].resolve({ ticket: 'first' }); await tick()
  assert.equal(h.sources.length, 1)
  h.realtime.stop()
  assert.equal(h.sources[0].closed, true)
})

test('同条消息从列表和横幅打开只扣一次未读，期间的新横幅不受影响', async () => {
  const h = harness()
  h.notice.receive([item(2)], 2)
  const opening = h.notice.openBanner()
  const reading = h.notice.markRead(2)
  assert.equal(h.reads.length, 1)
  h.notice.receive([item(3)], 3)
  h.reads[0].resolve(); await Promise.all([opening, reading])
  assert.equal(h.notice.state.unread, 2)
  assert.equal(h.notice.state.banner?.item.id, 3)
  const pending = h.notice.markRead(3)
  h.reads[1].resolve(); await pending
  assert.equal(h.notice.state.banner, null)
  assert.equal(h.notice.state.unread, 1)
})
