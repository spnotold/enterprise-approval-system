import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { loadTs } from './loadTs.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const { ref } = require('vue')

// 页面是 <script setup> 单文件组件，这里取出脚本块，在桩环境中直接执行页面逻辑。
function loadPage(kind = 'app', response) {
  const sfc = readFileSync(resolve(root, `pages/${kind}/list.vue`), 'utf8')
  const script = /<script setup lang="ts">([\s\S]*?)<\/script>/.exec(sfc)[1]
  const fields = kind === 'app' ? 'scope, status, statusOptions, statusIndex, selectStatus, setScope, swipe, changeDate, clearFilter, hasDates' : 'tab, switchTab'
  const expose = kind === 'notice' ? 'unreadOnly, setTab, tap' : `${fields}, keyword`
  const source = `${script}\nmodule.exports = { ${expose}, reload, list }`
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText

  const requests = []
  const hooks = {}
  const titles = []
  const fetch = async params => {
    requests.push({ ...params })
    if (response) return response(params)
    return { records: [], total: 0, page: params.page, size: params.size }
  }
  const api = { notifications: { list: fetch }, applications: { list: fetch }, tasks: { pending: fetch, done: fetch } }
  const listeners = new Map()
  const noop = () => {}
  const stubs = {
    vue: require('vue'),
    '@dcloudio/uni-app': new Proxy({}, { get: (_, name) => (fn) => { hooks[name] = fn } }),
    '@/lib/api': { api },
    '@/composables/useActionPermissions': { useActionPermissions: () => ({ reset: noop, get: noop, load: noop }) },
    '@/components/SwipeCell.vue': {},
    '@/components/AppCard.vue': {},
    '@/components/EmptyState.vue': {},
    '@/composables/useSwipeTabs': {
      closeSwipeCells: noop,
      useSwipeTabs: (index, count, select) => ({ index, count, select, suppressTap: ref(false) }),
    },
    '@/composables/usePagedList': loadTs('composables/usePagedList.ts', { '@/utils/feedback': { showError: noop } }, { uni: { stopPullDownRefresh: noop } }),
    '@/lib/idem': { newIdemKey: () => 'k' },
    '@/utils/action': { runIdempotent: noop },
    '@/utils/feedback': { confirm: noop, hideLoading: noop, loading: noop, showError: noop, toast: noop },
    '@/utils/time': loadTs('utils/time.ts'),
    '@/utils/nav': { goDetail: noop, openLink: noop },
    '@/utils/uniEvent': loadTs('utils/uniEvent.ts'),
    '@/stores/auth': { auth: { can: () => true }, requireLogin: async () => true },
    '@/stores/notice': { NOTICE_EVENT: 'notice', notice: { applyBadge: noop, markRead: noop, markSeen: noop } },
    '@/utils/labels': {
      APP_STATUS_LABEL: { DRAFT: '草稿', IN_APPROVAL: '审批中', APPROVED: '已通过', REJECTED: '已驳回', WITHDRAWN: '已撤回' },
      APP_STATUS_ORDER: ['DRAFT', 'IN_APPROVAL', 'APPROVED', 'REJECTED', 'WITHDRAWN'],
      APP_TYPE_LABEL: { EXPENSE: '报销', PURCHASE: '采购' },
    },
  }
  const module = { exports: {} }
  const uni = {
    setNavigationBarTitle: (o) => titles.push(o.title), stopPullDownRefresh: noop,
    $on: (name, fn) => listeners.set(name, fn), $off: name => listeners.delete(name),
    $emit: (name, data) => listeners.get(name)?.(data),
  }
  runInNewContext('(function(require, module, exports) {\n' + js + '\n})', { uni, console, Math })(
    (id) => { if (Object.hasOwn(stubs, id)) return stubs[id]; throw new Error(`unexpected import ${id}`) }, module, module.exports,
  )
  return { page: module.exports, requests, hooks, titles, uni }
}

const values = (page) => plain(page.statusOptions.value.map((o) => o.value))
const last = (requests) => requests[requests.length - 1]

test('提交日期支持单边、同日和清除，通知刷新沿用日期及已确认关键词', async () => {
  const { page, requests, hooks, uni } = loadPage()
  await hooks.onLoad({ type: 'PURCHASE', status: 'APPROVED' })
  const day = '2026-11-17'
  page.keyword.value = '设备'
  page.changeDate('from', { detail: { value: day } })
  assert.equal(last(requests).from, day)
  assert.equal(last(requests).to, undefined)
  page.changeDate('to', { detail: { value: day } })
  const confirmed = last(requests)
  assert.equal(confirmed.to, day)
  assert.equal(confirmed.type, 'PURCHASE')
  assert.equal(confirmed.status, 'APPROVED')
  page.keyword.value = '编辑中'
  uni.$emit('notice', [{ applicationId: 4 }])
  assert.notEqual(last(requests), confirmed)
  assert.deepEqual(last(requests), confirmed)
  page.clearFilter()
  assert.equal(last(requests).from, undefined)
  assert.equal(last(requests).to, undefined)
  assert.equal(page.hasDates.value, false)
})

test('无效日期或倒置区间不发请求，切换到草稿时移除提交日期', () => {
  const { page, requests } = loadPage()
  page.changeDate('to', { detail: { value: '2026-11-17' } })
  page.changeDate('from', { detail: { value: '2026-11-18' } })
  page.changeDate('from', { detail: { value: '2026-02-30' } })
  assert.equal(requests.length, 1)
  assert.equal(last(requests).to, '2026-11-17')
  page.selectStatus(1)
  assert.equal(last(requests).status, 'DRAFT')
  assert.equal(last(requests).to, undefined)
  assert.equal(page.hasDates.value, false)
})

test('本人范围提供草稿选项，并按所选草稿请求', () => {
  const { page, requests } = loadPage()
  assert.deepEqual(values(page), [null, 'DRAFT', 'IN_APPROVAL', 'APPROVED', 'REJECTED', 'WITHDRAWN'])
  page.selectStatus(1)
  assert.equal(page.status.value, 'DRAFT')
  assert.equal(last(requests).scope, 'mine')
  assert.equal(last(requests).status, 'DRAFT')
})

test('非本人范围不显示草稿选项，滑动切换的数量同步减少', () => {
  const { page } = loadPage()
  page.setScope('dept')
  assert.deepEqual(values(page), [null, 'IN_APPROVAL', 'APPROVED', 'REJECTED', 'WITHDRAWN'])
  assert.equal(page.swipe.count(), 5)
  page.setScope('granted')
  assert.equal(values(page).includes('DRAFT'), false)
  page.setScope('mine')
  assert.equal(page.swipe.count(), 6)
})

test('从草稿切到非本人范围时重置为全部，且不会发出草稿请求', () => {
  const { page, requests, titles } = loadPage()
  page.selectStatus(1)
  page.setScope('dept')
  assert.equal(page.scope.value, 'dept')
  assert.equal(page.status.value, null)
  assert.equal(page.statusIndex.value, 0)
  assert.deepEqual(plain(last(requests)), { scope: 'dept', page: 1, size: 10, type: null, status: null, keyword: null })
  assert.deepEqual(titles, ['本部门申请'])
})

test('切换范围保留非草稿状态，状态下标随选项对应', () => {
  const { page, requests } = loadPage()
  page.selectStatus(3)
  assert.equal(page.status.value, 'APPROVED')
  page.setScope('granted')
  assert.equal(page.status.value, 'APPROVED')
  assert.equal(page.statusIndex.value, 2)
  assert.equal(last(requests).status, 'APPROVED')
})

test('从非本人范围回到本人范围后可重新选择草稿', () => {
  const { page, requests } = loadPage()
  page.setScope('dept')
  page.setScope('mine')
  assert.equal(page.status.value, null)
  page.selectStatus(1)
  assert.equal(last(requests).status, 'DRAFT')
  assert.equal(last(requests).scope, 'mine')
})

test('带 status=DRAFT 进入部门范围时重置，不向后端发草稿', async () => {
  const { page, requests, hooks } = loadPage()
  await hooks.onLoad({ status: 'DRAFT', scope: 'dept' })
  assert.equal(page.status.value, null)
  assert.ok(requests.length > 0)
  assert.ok(requests.every((r) => !(r.scope !== 'mine' && r.status === 'DRAFT')))
  assert.equal(last(requests).scope, 'dept')
  assert.equal(last(requests).status, null)
})

test('带 status=DRAFT 进入本人范围时保留草稿筛选', async () => {
  const { page, requests, hooks } = loadPage()
  await hooks.onLoad({ status: 'DRAFT' })
  assert.equal(page.status.value, 'DRAFT')
  assert.equal(page.statusIndex.value, 1)
  assert.equal(last(requests).scope, 'mine')
  assert.equal(last(requests).status, 'DRAFT')
})

function plain(v) { return JSON.parse(JSON.stringify(v)) }

for (const kind of ['app', 'task']) {
  test(`${kind} 列表在前台收到通知自动更新，保留筛选且不提交输入中的搜索词`, async () => {
    const { page, requests, hooks, uni } = loadPage(kind)
    hooks.onShow()
    await hooks.onLoad({})
    page.keyword.value = '采购'
    if (kind === 'app') page.selectStatus(2)
    else page.switchTab('done')
    const query = last(requests)
    const count = requests.length
    page.keyword.value = '采购键盘'
    const notify = () => uni.$emit('notice', [{ type: 'APP_APPROVED', applicationId: 9 }])
    notify()
    assert.equal(requests.length, count + 1)
    assert.deepEqual(last(requests), query)
    assert.equal(page.keyword.value, '采购键盘')
    hooks.onHide()
    notify(); notify()
    assert.equal(requests.length, count + 1)
    hooks.onShow()
    assert.equal(requests.length, count + 2)
    assert.deepEqual(last(requests), query)
    hooks.onUnload()
    notify()
    assert.equal(requests.length, count + 2)
  })
}

test('通知刷新覆盖已展开的页，后续触底不漏页；旧响应不覆盖新搜索', async () => {
  const { usePagedList } = loadTs('composables/usePagedList.ts', { '@/utils/feedback': {} }, { uni: { stopPullDownRefresh() {} } })
  const rows = Array.from({ length: 150 }, (_, i) => i + 1)
  let paused = false, resume
  const list = usePagedList(async (page, size) => {
    assert.ok(size <= 100)
    const records = rows.slice((page - 1) * size, page * size)
    if (paused) await new Promise(resolve => { resume = resolve })
    return { page, size, records, total: rows.length }
  })
  await list.reload()
  for (let i = 1; i < 11; i++) await list.loadMore()
  rows.unshift(0)
  await list.refresh()
  assert.deepEqual([...list.items.value], rows.slice(0, 110))
  await list.loadMore()
  assert.deepEqual([...list.items.value], rows.slice(0, 120))
  paused = true
  const prior = list.refresh()
  paused = false
  rows.splice(0, rows.length, 999)
  await list.reload()
  resume(); await prior
  assert.deepEqual([...list.items.value], [999])
  assert.equal(list.finished.value, true)
})

const flush = () => new Promise(setImmediate)
for (const kind of ['task', 'app', 'notice']) {
  test(`${kind} 请求失败时旧记录不会串入新标签，重试从第一页开始`, async () => {
    let fail = false
    const h = loadPage(kind, () => {
      if (fail) throw new Error('网络中断')
      return { records: [{ id: 7 }], total: 1 }
    })
    await h.hooks.onLoad({}); await flush()
    assert.equal(h.page.list.items.value.length, 1)
    fail = true
    if (kind === 'task') h.page.switchTab('done')
    if (kind === 'app') h.page.setScope('dept')
    if (kind === 'notice') h.page.setTab(true)
    assert.equal(h.page.list.items.value.length, 0)
    await flush()
    assert.equal(h.page.list.failed.value, true)
    assert.equal(h.page.list.loaded.value, false)
    fail = false
    h.page.reload(); await flush()
    assert.equal(last(h.requests).page, 1)
    assert.equal(h.page.list.items.value.length, 1)
    fail = true
    await h.page.list.refresh()
    assert.equal(h.page.list.items.value.length, 1)
  })
}

test('底部切换保留筛选，工作台查看全部待办则回到未筛选的待办', async () => {
  const { page, hooks, uni, requests } = loadPage('task')
  await hooks.onLoad({})
  page.keyword.value = '差旅'; page.switchTab('done')
  hooks.onHide(); hooks.onShow()
  assert.equal(page.tab.value, 'done')
  hooks.onHide(); uni.$emit('eas:view-all', 'task'); hooks.onShow()
  assert.equal(page.tab.value, 'pending')
  assert.equal(last(requests).keyword, null)
  assert.equal(last(requests).type, null)
})

test('未读消息标记后不再出现，即使刷新失败；查看全部通知时退出未读筛选', async () => {
  let fail = false
  const { page, hooks, uni, requests } = loadPage('notice', () => {
    if (fail) throw new Error('刷新失败')
    return { records: [{ id: 2, read: false }], total: 1 }
  })
  await hooks.onLoad({}); page.setTab(true); await flush()
  fail = true
  await page.tap(page.list.items.value[0]); await flush()
  assert.equal(page.list.items.value.length, 0)
  hooks.onHide(); uni.$emit('eas:view-all', 'notice'); hooks.onShow()
  assert.equal(last(requests).unreadOnly, false)
})
