import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { compileScript, parse } from 'vue/compiler-sfc'
import * as vue from 'vue'
import ts from 'typescript'
import { loadTs } from './loadTs.mjs'

// 在内存中编译页面和附件组件，直接触发模板绑定的事件，保留真实的请求、校验和回填逻辑。
function component(path) {
  const isCustomElement = tag => ['view', 'text', 'button', 'label', 'picker', 'switch', 'textarea', 'input'].includes(tag)
  const source = readFileSync(new URL(`../${path}.vue`, import.meta.url), 'utf8')
  const { descriptor } = parse(source, { templateParseOptions: { isCustomElement } })
  const { content } = compileScript(descriptor, { id: 'test', inlineTemplate: true, templateOptions: { compilerOptions: { isCustomElement } } })
  const js = ts.transpileModule(content, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText
  return (modules, props = {}, emit = () => {}) => {
    const exports = {}
    runInNewContext(js, { exports, require: id => id.endsWith('.vue') ? { default: {} } : modules[id] })
    const render = exports.default.setup(props, { emit, expose() {} })
    function flatten(n) {
      if (!n || typeof n !== 'object') return []
      if (Array.isArray(n)) return n.flatMap(flatten)
      if (n.children?.default) return [n, ...flatten(n.children.default()), ...flatten(n.children.footer?.())]
      return [n, ...flatten(n.children)]
    }
    return () => flatten(render(props, []))
  }
}

const expense = component('pages/apply/expense'), picker = component('components/AttachmentPicker')
const time = loadTs('utils/time.ts')
const forms = loadTs('utils/applyForms.ts')
const noop = () => {}
const file = (id, contentType) => ({ id, contentType, originalName: `票据${id}`, sizeBytes: 100, sha256: `sha-${id}` })

async function open(t) {
  const scope = vue.effectScope()
  t.after(() => scope.stop())
  let load, hide, form
  const requests = [], saved = [], submitted = []
  const auth = { sessionGeneration: () => 1, requireLogin: async () => true }
  const ocr = loadTs('lib/invoiceOcr.ts', { vue, '@/stores/auth': auth, './config': { API_BASE: '/api', CLIENT_HEADERS: {} } }, {
    uni: { request: opts => requests.push(opts) },
  })
  const draft = vue.reactive({ busy: false, dirty: false })
  const modules = {
    vue: { ...vue, resolveComponent: name => name, withDirectives: node => node, onUnmounted: noop },
    '@dcloudio/uni-app': { onLoad: fn => { load = fn }, onHide: fn => { hide = fn } },
    '@/stores/auth': auth, '@/stores/dict': { dict: { state: { expenseTypes: [] }, loadExpenseTypes: noop } },
    '@/lib/api': { api: { applications: { linkable: async () => [], invoiceDuplicates: async () => [] } } },
    '@/lib/invoiceOcr': ocr, '@/lib/money': loadTs('lib/money.ts'), '@/utils/time': time, '@/utils/applyForms': forms,
    '@/lib/files': { ALLOWED_TYPES: ['image/jpeg', 'image/png', 'application/pdf'], isPdf: s => s === 'application/pdf', formatSize: String },
    '@/utils/uniEvent': loadTs('utils/uniEvent.ts'), '@/utils/palette': {},
    '@/utils/feedback': { loading: noop, hideLoading: noop, toast: noop },
    '@/composables/useFieldErrors': loadTs('composables/useFieldErrors.ts', { '@/lib/http': {}, '@/utils/feedback': {} }),
    '@/composables/useDraft': { useDraft: () => ({
      draft, trackDirty: source => { form = source() }, startTracking: noop,
      save: async body => { saved.push(body); return { id: 9 } }, submit: body => submitted.push(body),
    }) },
  }
  const render = scope.run(() => expense(modules))
  await load({})
  const row = form.items[1]
  row.attachments = [file(11, 'image/jpeg'), file(12, 'application/pdf'), file(13, 'image/png')]
  row.invoiceNos = ['第一张', '第二张', '第三张']
  row.amountCents = 4500
  const attachment = () => render().filter(n => n.props?.onRecognize)[1].props
  const props = vue.reactive({
    modelValue: row.attachments, get invoiceNos() { return row.invoiceNos }, withInvoiceNo: true, refType: 'EXPENSE_INVOICE',
    warnings: {}, maxCount: 10, allowedTypes: [], readonly: false,
  })
  const files = scope.run(() => picker(modules, props, (event, value) => {
    if (event === 'recognize') return attachment().onRecognize(value)
    if (event === 'update:invoiceNos') row.invoiceNos = value
  }))
  const buttons = () => files().filter(n => n.children === '识别票据')
  const button = label => render().find(n => n.children === label)?.props
  return { render, requests, saved, submitted, row, files, props, buttons, button, draft, hide }
}

test('只在可编辑的报销票据旁显示入口，点击才空体 POST，回填结果与附件组件、保存内容一致', async t => {
  const h = await open(t)
  h.props.readonly = true
  assert.equal(h.buttons().length, 0)
  h.props.readonly = false
  h.props.refType = 'TRAVEL_ATTACHMENT'
  assert.equal(h.buttons().length, 0)
  h.props.refType = 'EXPENSE_INVOICE'
  assert.equal(h.buttons().length, 3)
  assert.equal(h.requests.length, 0)
  h.buttons()[1].props.onTap()
  const req = h.requests[0]
  assert.equal(req.url, '/api/files/12/invoice-ocr')
  assert.equal(req.method, 'POST')
  assert.equal(req.data, undefined)
  const text = '<原文>\n' + '8'.repeat(1995)
  req.success({ statusCode: 200, data: { code: 0, data: { invoiceNo: 'ABC', amountCents: 2800, occurDate: null, text } } })
  await new Promise(setImmediate)
  assert.ok(h.render().some(n => n.children === text))
  assert.ok(h.render().some(n => typeof n.children === 'string' && n.children.includes('不会累加')))
  assert.ok(h.button('确认回填').disabled)
  assert.ok(h.render().some(n => n.children === '当前：¥45.00'))
  const choices = h.render().filter(n => n.type === 'switch')
  const [no, , amount] = choices
  no.props.onChange({ detail: { value: true } })
  const input = h.render().find(n => n.props?.placeholder === '未识别，可手动填写')
  input.props['onUpdate:modelValue']('00023')
  amount.props.onChange({ detail: { value: true } })
  assert.ok(h.render().some(n => n.children === '将替换：¥45.00'))
  assert.equal(h.row.invoiceNos[1], '第二张')
  assert.equal(h.row.amountCents, 4500)
  assert.equal(h.button('确认回填').disabled, false)
  h.button('确认回填').onTap()
  await vue.nextTick()
  assert.equal(h.row.amountCents, 2800)
  assert.equal(h.files().filter(n => n.type === 'input')[1].props.value, '00023')
  h.files().find(n => n.type === 'input').props.onInput({ detail: { value: '001' } })
  assert.equal(h.row.invoiceNos.join(','), '001,00023,第三张')
  assert.equal(h.submitted.length + h.saved.length, 0)
  await h.button('保存草稿').onTap()
  const item = h.saved[0].items[0]
  assert.equal(item.invoices[1].attachmentId, 12)
  assert.equal(item.invoices[1].invoiceNo, '00023')
  assert.equal(JSON.stringify(item).includes('原文'), false)
})

test('失败允许重试，日期可补填；隐藏页面、保存后均不展示旧识别结果', async t => {
  const h = await open(t)
  h.buttons()[0].props.onTap()
  h.requests[0].success({ statusCode: 503, data: { code: 50000, message: '暂时无法识别' } })
  await new Promise(setImmediate)
  assert.ok(h.render().some(n => typeof n.children === 'string' && n.children.includes('暂时无法识别')))
  h.button('重试').onTap()
  const reply = req => req.success({ statusCode: 200, data: { code: 0, data: { invoiceNo: null, amountCents: null, occurDate: null, text: '' } } })
  reply(h.requests[1])
  await new Promise(setImmediate)
  h.render().filter(n => n.type === 'switch')[1].props.onChange({ detail: { value: true } })
  const date = h.render().filter(n => n.type === 'picker' && n.props.mode === 'date').at(-1)
  date.props.onChange({ detail: { value: time.addDays(time.todayCN(), 1) } })
  assert.ok(h.button('确认回填').disabled)
  date.props.onChange({ detail: { value: time.todayCN() } })
  h.button('确认回填').onTap()
  assert.equal(h.row.occurDate, time.todayCN())
  for (const stop of [h.hide, () => { h.draft.busy = true; h.draft.busy = false }]) {
    h.buttons()[1].props.onTap()
    stop()
    reply(h.requests.at(-1))
    await new Promise(setImmediate)
    assert.equal(h.button('确认回填'), undefined)
  }
  assert.equal(h.row.invoiceNos[0], '第一张')
  assert.equal(h.row.amountCents, 4500)
})
