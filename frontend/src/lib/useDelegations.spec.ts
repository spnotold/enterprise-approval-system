import { effectScope, ref } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { Delegation } from './api/me'
import { addDays, isDateString, todayShanghai } from './datetime'
import { pathPreviewMessage } from './pathPreview'
import type { Me } from './types'
import { canDelegate, useDelegations } from './useDelegations'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('./http', () => ({ http, toApiError: (e: unknown) => e }))

const path = '/me/delegations'
const me: Me = {
  id: 1, realName: '李研', username: 'li', email: '', deptName: '财务部', deptId: 5,
  permissions: ['TASK_HANDLE'], roles: [{ code: 'FINANCE_APPROVER', name: '财务审批人', primaryHandler: true }],
  headDeptIds: [], grants: [], emailNotify: false,
}
const admin: Me = { ...me, roles: [...me.roles, { code: 'SYS_ADMIN', name: '管理员', primaryHandler: false }] }
const other = { id: 2, realName: '吴审', deptName: '财务部' }
const record: Delegation = {
  id: 7, delegate: other, delegator: me, startDate: '2028-01-01', endDate: '2028-01-10',
  reason: '休假期间请代批', status: 'ACTIVE',
}
const received: Delegation = { ...record, id: 8, delegate: me, delegator: other }

function setup(records: Delegation[] = []) {
  const user = ref<Me | null>(me)
  const today = vi.fn(() => todayShanghai(Date.parse('2027-12-31T16:00:00Z')))
  const confirmRevoke = vi.fn(async (_message: string) => true)
  const success = vi.fn()
  http.post.mockReset()
  http.get.mockReset().mockImplementation(async url => {
    if (url === path) return records
    if (url === `${path}/candidates`) return [me, other]
    throw new Error(`意外的请求：${url}`)
  })
  const scope = effectScope()
  const panel = scope.run(() => useDelegations({ currentUser: () => user.value, today, addDays, isDateString, confirmRevoke, success }))!
  return { ...panel, scope, user, today, confirmRevoke, success }
}

async function editor(records?: Delegation[]) {
  const panel = setup(records)
  await panel.refresh()
  await panel.beginCreate()
  Object.assign(panel.form, { delegateId: other.id, reason: `  ${record.reason}\u3000` })
  return panel
}

describe('个人审批委托', () => {
  it('要求处理权限，兼有管理员角色也不得访问', async () => {
    const p = setup()
    expect(canDelegate(me)).toBe(true)
    for (const user of [null, { ...me, permissions: [] }, admin]) {
      expect(canDelegate(user)).toBe(false)
      p.user.value = user
      await p.refresh()
      await p.beginCreate()
    }
    expect(http.get).not.toHaveBeenCalled()
  })

  it('只提交候选人、首尾日期和去空白的原因；闰年可满 90 天，双击只发一次，成功后读取最新列表', async () => {
    const p = await editor()
    expect(p.form.startDate).toBe('2028-01-01')
    expect(p.maxEnd.value).toBe('2028-03-30')
    expect(p.candidates.value.map(c => c.id)).toEqual([other.id])
    p.form.endDate = p.maxEnd.value
    http.get.mockResolvedValueOnce([record])
    http.post.mockResolvedValueOnce(undefined)
    await Promise.all([p.submit(), p.submit()])
    expect(http.post.mock.calls).toEqual([[path, {
      delegateId: other.id, startDate: '2028-01-01', endDate: '2028-03-30', reason: record.reason,
    }]])
    expect(http.get.mock.calls).toEqual([[path], [`${path}/candidates`], [path]])
    expect(p.state.editing).toBe(false)
    expect(p.rows.value[0].person.realName).toBe(other.realName)
  })

  it('日期需真实、顺序正确且最多 90 天；跨上海午夜再次校验，不能选本人或名单外人员', async () => {
    const p = await editor()
    const valid = { ...p.form }
    for (const patch of [
      { startDate: '2027-12-31' }, { endDate: '2028-02-30' }, { endDate: '2028-03-31' },
      { startDate: '2028-01-02' }, { reason: '  四个汉字  ' }, { reason: '字'.repeat(201) },
      { delegateId: me.id }, { delegateId: 999 }, { delegateId: null },
    ]) {
      Object.assign(p.form, valid, patch)
      await p.submit()
      expect(p.state.error).not.toBe('')
    }
    Object.assign(p.form, valid)
    p.today.mockReturnValue('2028-01-02')
    await p.submit()
    expect(p.state.error).toContain('今天')
    expect(http.post).not.toHaveBeenCalled()
    p.changeStart('2028-01-02')
    expect(p.form.endDate).toBe('2028-01-02')
    p.form.reason = ` ${'好'.repeat(200)} `
    await p.submit()
    expect(http.post.mock.calls[0][1].reason).toHaveLength(200)
  })

  it('扩展汉字按一个字符统计，委托原因计数与提交校验一致', async () => {
    const p = await editor()
    p.form.reason = '  𠮷方出差  '
    expect(p.reasonLength.value).toBe(4)
    await p.submit()
    expect(http.post).not.toHaveBeenCalled()
    p.form.reason = '  𠮷方出差中  '
    expect(p.reasonLength.value).toBe(5)
    await p.submit()
    expect(http.post.mock.calls[0][1].reason).toBe('𠮷方出差中')
  })

  it('发出和收到的有效委托在最后一天仍不可重叠，已撤销记录不占用日期', async () => {
    for (const row of [record, received]) {
      const p = await editor([row, { ...record, id: 9, endDate: '2028-01-15', status: 'REVOKED' }])
      p.changeStart('2028-01-10')
      await p.submit()
      expect(p.state.error).toMatch(/重叠|转委托/)
      expect(http.post).not.toHaveBeenCalled()
      p.changeStart('2028-01-11')
      await p.submit()
      expect(http.post).toHaveBeenCalledOnce()
    }
  })

  it('候选人加载失败可重试；同名同事能区分，刷新后仍按原编号选中', async () => {
    const p = setup()
    await p.refresh()
    http.get.mockRejectedValueOnce({ message: '连接中断' })
    await p.beginCreate()
    expect(p.state.candidateError).toBe('连接中断')
    const namesake = { ...other, id: 5 }
    http.get.mockResolvedValueOnce([]).mockResolvedValueOnce([namesake, other])
    await p.refresh()
    expect(p.state.candidateError).toBe('')
    expect(p.candidates.value.map(c => c.label)).toEqual(['吴审（编号 5）', '吴审（编号 2）'])
    p.form.delegateId = 5
    http.get.mockResolvedValueOnce([]).mockResolvedValueOnce([other, namesake])
    await p.refresh()
    expect(p.form.delegateId).toBe(5)
  })

  it('冲突自动重查列表和候选人，保留草稿，但不把失效选择指向其他人', async () => {
    const p = await editor()
    http.post.mockRejectedValueOnce({ code: 40901, message: '委托时间冲突', errors: [] })
    http.get.mockResolvedValueOnce([record]).mockResolvedValueOnce([{ ...other, id: 3 }])
    await p.submit()
    expect(p.state.error).toBe('委托时间冲突')
    expect(p.state.editing).toBe(true)
    expect(p.form.reason.trim()).toBe(record.reason)
    expect(p.form.delegateId).toBeNull()
    expect(p.rows.value[0].id).toBe(record.id)
    expect(http.get.mock.calls.slice(-2)).toEqual([[path], [`${path}/candidates`]])
    expect(http.post).toHaveBeenCalledOnce()
  })

  it('撤销仅限本人发出且待生效或生效中的记录；确认前锁定，取消不写，确认后空请求体并刷新', async () => {
    const p = setup([record, received, { ...record, id: 9, status: 'SCHEDULED' },
      { ...record, id: 10, status: 'REVOKED' }, { ...record, id: 11, status: 'EXPIRED' }])
    await p.refresh()
    expect(p.rows.value.filter(r => r.revocable).map(r => r.id)).toEqual([7, 9])
    for (const id of [8, 10, 11]) await p.revoke(id)
    p.state.tab = 'received'
    expect(p.rows.value.map(r => [r.id, r.person.realName, r.revocable])).toEqual([[8, other.realName, false]])
    await p.revoke(8)
    expect(p.confirmRevoke).not.toHaveBeenCalled()
    p.state.tab = 'sent'
    p.confirmRevoke.mockResolvedValueOnce(false)
    await Promise.all([p.revoke(7), p.revoke(7)])
    expect(p.confirmRevoke).toHaveBeenCalledOnce()
    expect(http.post).not.toHaveBeenCalled()
    http.get.mockResolvedValueOnce([{ ...record, status: 'REVOKED' }])
    await p.revoke(7)
    expect(http.post.mock.calls).toEqual([[`${path}/7/revoke`]])
    expect(p.rows.value[0].revocable).toBe(false)
  })

  it('撤销确认中换账号或退出页面，不发送原操作', async () => {
    for (const leave of ['switch', 'close']) {
      const p = setup([record])
      await p.refresh()
      const revoking = p.revoke(record.id)
      if (leave === 'switch') p.user.value = { ...me, id: 6 }
      else p.scope.stop()
      await revoking
      expect(http.post).not.toHaveBeenCalled()
    }
  })

  it('写入成功但列表刷新失败时，关闭表单并单独提示刷新失败，重试不重复写入', async () => {
    const p = await editor()
    http.get.mockRejectedValueOnce({ message: '连接中断' })
    await p.submit()
    expect(p.success).toHaveBeenCalledWith('委托已创建')
    expect(p.state).toMatchObject({ listError: '连接中断', editing: false, error: '' })
    await p.refresh()
    expect(p.state.listError).toBe('')
    expect(http.post).toHaveBeenCalledOnce()
  })
})

it('审批路径同时展示会签人和服务端的委托说明', async () => {
  const note = '李研委托吴审审批'
  const preview = pathPreviewMessage({ errors: [], nodes: [{
    seq: 1, name: '财务审批', mode: 'COUNTERSIGN', candidates: [other, { id: 3, realName: '陈会' }],
    effective: true, assignee: null, resolveNote: note, conditionText: null,
  }] })
  const html = await renderToString(preview)
  expect(html).toContain('吴审（财务部）、陈会')
  expect(html).toContain(note)
})
