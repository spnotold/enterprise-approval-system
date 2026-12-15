import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { compileScript, parse } from 'vue/compiler-sfc'
import * as vue from 'vue'
import ts from 'typescript'
import { loadTs } from './loadTs.mjs'

// 编译真实组件；检查渲染出的文字和事件，无需浏览器或设备。
function mount(path, props, stubs = {}, uni = {}, emit = () => {}) {
  const isCustomElement = tag => tag !== 'BottomSheet'
  const { descriptor } = parse(readFileSync(new URL(`../${path}.vue`, import.meta.url), 'utf8'), { templateParseOptions: { isCustomElement } })
  const { content } = compileScript(descriptor, {
    id: 'test', inlineTemplate: true, templateOptions: { compilerOptions: { isCustomElement } },
  })
  const js = ts.transpileModule(content, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
  const exports = {}
  const modules = { vue: { ...vue, resolveComponent: name => name, withDirectives: node => node }, '@/utils/labels': loadTs('utils/labels.ts'), '@/utils/time': loadTs('utils/time.ts'), ...stubs }
  runInNewContext(js, { exports, uni, require: id => id.endsWith('.vue') ? { default: {} } : modules[id] })
  const render = exports.default.setup(props, { emit, expose() {} })
  function flatten(n) {
    if (!n || typeof n !== 'object') return []
    if (Array.isArray(n)) return n.flatMap(flatten)
    if (n.children?.footer) return [n, ...flatten(n.children.footer())]
    return [n, ...flatten(n.children)]
  }
  return () => flatten(render(props, []))
}
const text = nodes => nodes.map(n => typeof n.children === 'string' ? n.children.trim() : '').join('')
const time = '2026-11-20T10:00:00Z'

test('日志保留真实状态变化；同状态同意、转办保留动作、节点、人员、意见，不重复版本', () => {
  const log = { createdAt: time, nodeName: '财务会签', operatorName: '吴审', templateVersionNo: 1, fromStatus: 'IN_APPROVAL', toStatus: 'IN_APPROVAL' }
  const render = mount('components/detail/LogList', { logs: [
    { ...log, id: 1, action: 'SUBMIT', fromStatus: 'DRAFT' },
    { ...log, id: 2, action: 'APPROVE', comment: '已核实金额' },
    { ...log, id: 3, action: 'TRANSFER', operatorName: '管理员', comment: '由 甲 转给 乙：出差' },
    { ...log, id: 4, action: 'APPROVE', toStatus: 'APPROVED' },
  ] })
  const visible = text(render())
  assert.match(visible, /草稿 → 审批中/)
  assert.match(visible, /吴审同意财务会签.*已核实金额/)
  assert.match(visible, /管理员转办财务会签.*由 甲 转给 乙：出差/)
  assert.match(visible, /审批中 → 已通过/)
  assert.doesNotMatch(visible, /审批中 → 审批中|模板|v1/)
})

const task = (id, realName, status) => ({ id, assignee: { realName }, status, actedAt: time })
test('会签驳回只在驳回章上署实际驳回者；展开仍有其他人的记录，关联单不臆测意见', () => {
  const node = { seq: 2, name: '财务会签', status: 'REJECTED', mode: 'COUNTERSIGN', finishedAt: time,
    tasks: [task(1, '甲', 'APPROVED'), task(2, '乙', 'TRANSFERRED'), task(3, '丙', 'REJECTED'), task(4, '丁', 'CANCELED')] }
  const render = mount('components/SignatureBar', { flow: { nodes: [node] }, hideComments: true })
  const handler = render().find(n => n.props?.class === 'sig-handler')
  assert.equal(handler.children, '丙')
  render().find(n => n.props?.onTap).props.onTap()
  const expanded = text(render())
  assert.match(expanded, /甲已同意.*乙已转办.*丙已驳回.*丁已取消/)
  assert.doesNotMatch(expanded, /未填写意见/)
})

test('时间线区分取消与完成、转办原因与审批意见，未到达的会签不显示虚假进度', () => {
  const node = { seq: 1, mode: 'COUNTERSIGN', name: '会签节点', requiredCount: 2, approvedCount: 0, status: 'CANCELED',
    finishedAt: time, activatedAt: time, tasks: [{ ...task(1, '甲', 'TRANSFERRED'), comment: '休假' }] }
  const render = mount('components/FlowTimeline', { flow: { nodes: [node, { ...node, seq: 2, requiredCount: 3, status: 'NOT_REACHED', tasks: [], finishedAt: null, activatedAt: null }] } })
  const visible = text(render())
  assert.match(visible, /会签 0\/2.*转办原因：休假.*取消于/)
  assert.doesNotMatch(visible, /完成于|0\/3/)
})

test('差旅草稿加载失败不可保存或提交，点击重试取回原单才可操作', async () => {
  let start, attempts = 0
  const errors = []
  const noop = () => {}
  const draft = vue.reactive({ id: null, busy: false })
  const render = mount('pages/apply/travel', {}, {
    '@dcloudio/uni-app': { onLoad: fn => { start = fn } },
    '@/stores/auth': { requireLogin: async () => true },
    '@/utils/feedback': { loading: noop, hideLoading: noop, showError: e => errors.push(e.message) },
    '@/composables/useFieldErrors': { useFieldErrors: () => ({ general: vue.ref([]), clear: noop, get: noop, first: noop }) },
    '@/composables/useDraft': { useDraft: () => ({ draft, trackDirty: noop, startTracking: noop, markClean: noop,
      async load(id) {
        assert.equal(id, 17)
        if (++attempts === 1) throw new Error('网络超时')
        Object.assign(draft, { id, appNo: 'TR-17' })
        return { title: '北京出差', travel: { companions: [], attachments: [] } }
      },
    }) },
  }, { setNavigationBarTitle: noop })
  const buttons = () => render().filter(n => ['保存草稿', '提交'].includes(n.children))
  await start({ id: '17' })
  assert.deepEqual(errors, ['网络超时'])
  assert.equal(buttons().length, 2)
  assert.ok(buttons().every(n => n.props.disabled))
  await render().find(n => n.children === '重试').props.onTap()
  assert.equal(attempts, 2)
  assert.match(text(render()), /草稿 TR-17/)
  assert.ok(buttons().every(n => !n.props.disabled))
})

test('登录页用户名键盘“下一步”将焦点送到密码框，失焦后允许再次跳转', () => {
  const render = mount('pages/login/index', {}, { '@dcloudio/uni-app': { onLoad() {} } }, { getSystemInfoSync: () => ({}) })
  const inputs = () => render().filter(n => n.type === 'input')
  for (let i = 0; i < 2; i++) {
    assert.equal(inputs()[1].props.focus, false)
    inputs()[0].props.onConfirm()
    inputs()[0].props.onBlur()
    assert.equal(inputs()[1].props.focus, true)
    inputs()[1].props.onBlur()
  }
})

test('催办沿用后台给的再提醒时间；未到时不重复弹确认或发送，过期后可再次催办', async () => {
  const prompts = [], messages = [], calls = []
  const nextAllowedAt = '2099-05-01T04:00:00+08:00'
  const { urgeApplication } = loadTs('utils/action.ts', {
    '@/lib/api': { api: { applications: { urge: async id => { calls.push(id); return { urged: true, nextAllowedAt } } } } },
    '@/lib/http': {}, '@/lib/idem': { newIdemKey: () => 'key' },
    './feedback': { loading() {}, hideLoading() {}, confirm: async opts => { prompts.push(opts); return true }, toast: msg => messages.push(msg) },
  })
  const d = { id: 17, urgeNextAllowedAt: '2020-05-01T04:00:00+08:00' }
  await urgeApplication(d); await urgeApplication(d)
  assert.deepEqual(calls, [17])
  assert.equal(prompts.length, 1)
  assert.match(messages[1], /2099-05-01 04:00/)
})

async function approvalSheet() {
  const props = vue.reactive({ visible: false, taskId: 9, appVersion: 3, mode: 'approve' })
  const events = [], calls = []
  const render = mount('components/ApproveSheet', props, {
    '@/lib/http': { toApiError: err => err }, '@/lib/idem': { newIdemKey: () => 'key' },
    '@/lib/api': { api: { tasks: { approve: async (id, body, key) => {
      calls.push([id, body.appVersion, key])
      if (calls.length === 1) throw { isNetwork: true }
      return { status: 'APPROVED' }
    } } } },
    '@/utils/feedback': { toast() {}, confirm: async () => { props.taskId = 10; props.appVersion = 4; return true } },
  }, {}, event => { events.push(event); props.visible = false })
  props.visible = true
  await vue.nextTick()
  const confirm = render().find(n => n.props?.onConfirm).props.onConfirm
  return { props, events, calls, confirm }
}

test('审批面板打开后待办被撤回或换人，收起旧面板，迟到的确认不会发送', async () => {
  for (const id of [null, 10]) {
    const h = await approvalSheet()
    h.props.taskId = id
    await vue.nextTick()
    await h.confirm()
    assert.deepEqual(h.events, ['close'])
    assert.deepEqual(h.calls, [])
  }
})

test('网络重试时即使详情刷新，也只重试用户刚刚确认的那笔待办和版本', async () => {
  const h = await approvalSheet()
  await h.confirm()
  assert.deepEqual(h.calls, [[9, 3, 'key'], [9, 3, 'key']])
  assert.deepEqual(h.events, ['done'])
})
