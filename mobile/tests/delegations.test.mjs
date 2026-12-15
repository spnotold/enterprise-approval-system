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

function delegationPage(t, user, http) {
  let start, pull
  const confirmations = [], messages = []
  const scope = vue.effectScope()
  t.after(() => scope.stop())
  const render = scope.run(() => mount('pages/me/delegations', {}, {
    '@dcloudio/uni-app': { onLoad: fn => { start = fn }, onPullDownRefresh: fn => { pull = fn } },
    '@/stores/auth': { auth: { state: { me: user } }, requireLogin: async () => true },
    '@/lib/useDelegations': loadTs('lib/useDelegations.ts', { '../http': { http }, './http': { toApiError: e => e } }),
    '@/utils/uniEvent': loadTs('utils/uniEvent.ts'),
    '@/utils/feedback': { confirm: async opts => { confirmations.push(opts); return true }, toast: msg => messages.push(msg) },
  }, { stopPullDownRefresh() {} }))
  const tap = label => render().find(n => n.props?.onTap && n.children === label).props.onTap()
  return { start, pull, render, tap, confirmations, messages }
}

const handler = { id: 4, realName: '吴审', permissions: ['TASK_HANDLE'], roles: [{ code: 'FINANCE_APPROVER' }] }
const teammate = { id: 8, realName: '李研', deptName: '财务部' }

test('直接打开审批委托页也校验权限，管理员兼任审批人时不请求记录', async t => {
  for (const user of [{ ...handler, permissions: [] }, { ...handler, roles: [...handler.roles, { code: 'SYS_ADMIN' }] }]) {
    const page = delegationPage(t, user, { get: () => assert.fail('不应请求委托接口') })
    await page.start()
    await page.pull()
    assert.match(text(page.render()), /当前账号不能使用审批委托/)
    assert.doesNotMatch(text(page.render()), /新建委托/)
  }
})

test('移动端用原生选择器创建委托，切到收到的记录看不到撤销，撤销本人委托需确认并刷新', async t => {
  const path = '/me/delegations'
  const requests = []
  const records = []
  const page = delegationPage(t, handler, {
    get: async url => {
      requests.push([url])
      return url === `${path}/candidates` ? [teammate] : records.map(r => ({ ...r }))
    },
    post: async (...args) => {
      requests.push(args)
      if (args[0] === path) {
        records.push({ ...args[1], id: 10, delegate: teammate, delegator: handler, status: 'SCHEDULED' })
        records.push({ ...args[1], id: 11, delegate: handler, delegator: teammate, status: 'EXPIRED', reason: '收到的委托原因' })
      } else records[0].status = 'REVOKED'
    },
  })
  await page.start()
  await page.tap('新建委托')
  const pickers = () => page.render().filter(n => n.type === 'picker')
  pickers()[0].props.onChange({ detail: { value: 0 } })
  pickers()[1].props.onChange({ detail: { value: '2092-01-01' } })
  assert.equal(pickers()[2].props.start, '2092-01-01')
  assert.equal(pickers()[2].props.end, '2092-03-30')
  pickers()[2].props.onChange({ detail: { value: '2092-01-09' } })
  page.render().find(n => n.type === 'textarea').props['onUpdate:modelValue']('  外出期间请代批  ')
  await page.tap('确认委托')
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [[path], [`${path}/candidates`], [path, {
    delegateId: 8, startDate: '2092-01-01', endDate: '2092-01-09', reason: '外出期间请代批',
  }], [path]])
  assert.match(text(page.render()), /李研.*待生效.*外出期间请代批.*撤销/)
  page.tap('委托给我的')
  assert.match(text(page.render()), /李研.*已到期.*收到的委托原因/)
  assert.doesNotMatch(text(page.render()), /外出期间请代批/)
  assert.ok(!page.render().some(n => n.children === '撤销'))
  page.tap('我委托的')
  await page.tap('撤销')
  assert.match(page.confirmations[0].content, /李研.*2092-01-01.*2092-01-09/)
  assert.deepEqual(requests.slice(-2), [[`${path}/10/revoke`], [path]])
  assert.match(text(page.render()), /已撤销/)
  assert.deepEqual(page.messages, ['委托已创建', '委托已撤销'])
})

test('移动端审批详情的时间线和展开的签批栏均展示服务端委托说明', () => {
  const node = { seq: 2, name: '财务审批', mode: 'SINGLE', assignee: teammate, tasks: [], status: 'ACTIVE', resolveNote: '吴审委托李研审批' }
  const props = { flow: { nodes: [node] } }
  const timeline = mount('components/FlowTimeline', props)
  assert.match(text(timeline()), /李研.*吴审委托李研审批/)
  const signatures = mount('components/SignatureBar', props)
  signatures().find(n => n.props?.onTap).props.onTap()
  assert.match(text(signatures()), /吴审委托李研审批/)
})
