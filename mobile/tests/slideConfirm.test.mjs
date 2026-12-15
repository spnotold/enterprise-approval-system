import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { initPreContext, preHtml, preJs } from '@dcloudio/uni-cli-shared'
import { compileScript, parse } from 'vue/compiler-sfc'
import * as vue from 'vue'
import ts from 'typescript'
import { loadTs } from './loadTs.mjs'

// 按平台编译真实模板，直接调用渲染出的事件，并检查屏幕和读屏文案。
const source = readFileSync(new URL('../components/SlideConfirm.vue', import.meta.url), 'utf8')
const gesture = loadTs('utils/slideGesture.ts')
function compile(platform) {
  initPreContext(platform)
  const { descriptor } = parse(preHtml(preJs(source)))
  const { content } = compileScript(descriptor, {
    id: 'slide', inlineTemplate: true, templateOptions: { compilerOptions: { isCustomElement: () => true } },
  })
  return ts.transpileModule(content, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, removeComments: true },
  }).outputText
}
const h5 = compile('h5'), mp = compile('mp-weixin')

function slider({ width = 1280, height = 800, touches = 0, coarse = false, mini = false } = {}) {
  const emitted = [], exports = {}, cleanup = []
  const window = Object.assign(new EventTarget(), {
    innerWidth: width, innerHeight: height, navigator: { maxTouchPoints: touches },
    matchMedia: query => ({ matches: coarse && query.includes('pointer: coarse') }),
  })
  const query = { in: () => query, select: () => query, boundingClientRect: fn => { fn({ width: 248 }); return query }, exec() {} }
  const modules = {
    vue: { ...vue, getCurrentInstance: () => ({}), onMounted: fn => fn(), nextTick: fn => fn(), onBeforeUnmount: fn => cleanup.push(fn) },
    '@/utils/slideGesture': gesture,
  }
  runInNewContext(mini ? mp : h5, {
    exports, require: id => modules[id], setTimeout, clearTimeout,
    uni: { upx2px: () => 48, createSelectorQuery: () => query, vibrateShort() {}, showToast() {} },
    ...(!mini && { window, navigator: window.navigator }),
  })
  const component = exports.default
  const props = Object.fromEntries(Object.entries(component.props).map(([key, prop]) => [key, prop.default]))
  const render = component.setup(props, { emit: event => emitted.push(event), expose() {} })
  const children = () => render(props, []).children[0].children
  const knob = () => children().find(node => node.props?.class?.includes('slide-knob')).props
  const hint = () => children().find(node => node.props?.class === 'slide-hint').children
  const key = (key, repeat = false) => knob().onKeydown?.({ key, repeat, preventDefault() {} })
  const touch = (type, x = 0) => knob()[`onTouch${type}`](Object.assign(new Event(type), { touches: [{ clientX: x, clientY: 0 }] }))
  return { window, emitted, knob, hint, key, touch, unmount: () => cleanup.forEach(fn => fn()) }
}

function assertSlideOnly(s) {
  for (const key of [null, 'Enter', ' ', 'Enter']) {
    if (key) s.key(key)
    assert.equal(s.hint(), '向右滑动以同意')
    assert.notEqual(s.knob().tabindex, 0)
    assert.equal(s.knob()['aria-label'], s.hint())
    assert.equal(s.knob()['aria-valuetext'], s.hint())
    assert.deepEqual(s.emitted, [])
  }
}

test('手机尺寸 H5、宽屏触控和粗指针设备不提示或接受键盘确认', () => {
  for (const env of [{ width: 375, height: 812 }, { width: 812, height: 375 }, { touches: 5 }, { coarse: true }]) {
    const s = slider(env)
    assertSlideOnly(s)
    s.touch('start'); s.touch('move', 200); s.touch('end')
    assert.deepEqual(s.emitted, ['confirm'])
  }
})

test('桌面键盘需两次独立按键；切到手机尺寸清除待确认，恢复桌面不能补确认', () => {
  const s = slider()
  assert.equal(s.knob().tabindex, 0)
  assert.match(s.knob()['aria-label'], /Enter/)
  s.key('Enter'); s.key('Enter', true)
  assert.match(s.hint(), /再按一次/)
  s.window.innerWidth = 375
  s.window.dispatchEvent(new Event('resize'))
  assertSlideOnly(s)
  s.window.innerWidth = 1280
  s.window.dispatchEvent(new Event('resize'))
  s.key(' ')
  assert.deepEqual(s.emitted, [])
  s.key(' ')
  assert.deepEqual(s.emitted, ['confirm'])
  s.unmount()
})

test('未识别出触屏时，实际触摸也会退出键盘待确认；小程序只走触摸', () => {
  assert.doesNotMatch(mp, /Enter|空格/)
  for (const mini of [false, true]) {
    const s = slider({ mini })
    if (mini) assert.equal(s.knob().onKeydown, undefined)
    else s.key('Enter')
    s.touch('start'); s.touch('move', 100); s.touch('end')
    if (!mini) assertSlideOnly(s)
    s.touch('start'); s.touch('move', 200); s.touch('cancel'); s.touch('end')
    assert.deepEqual(s.emitted, [])
    s.touch('start'); s.touch('move', 200); s.touch('end')
    assert.deepEqual(s.emitted, ['confirm'])
  }
})

test('鼠标拖动失焦取消，正常拖到底松开只确认一次', () => {
  const s = slider()
  for (const blur of [true, false]) {
    s.knob().onMousedown(Object.assign(new Event('mousedown'), { button: 0, clientX: 0, clientY: 0 }))
    s.window.dispatchEvent(Object.assign(new Event('mousemove'), { clientX: 200, clientY: 0 }))
    if (blur) s.window.dispatchEvent(new Event('blur'))
    s.window.dispatchEvent(new Event('mouseup'))
    assert.deepEqual(s.emitted, blur ? [] : ['confirm'])
  }
})
