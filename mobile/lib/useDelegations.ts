// ⚠ 此文件由 mobile/scripts/sync-lib.mjs 从 frontend/src/lib/useDelegations.ts 原样复制生成，请勿手动修改。
// 修改请改 Web 端源文件后执行 npm run sync-lib。
// Web 和 uni-app 共用同一套委托规则。界面只根据本人记录做预检，最终资格与冲突由服务端判断。
import { computed, onScopeDispose, reactive, ref, watch } from 'vue'
import { me, type Delegation } from './api/me'
import { toApiError } from './http'
import type { Me, UserBrief } from './types'

export const delegationStatus = {
  SCHEDULED: '待生效', ACTIVE: '生效中', EXPIRED: '已到期', REVOKED: '已撤销',
} satisfies Record<Delegation['status'], string>

export const delegationHint = '委托只对生效期间新提交的申请有效。已提交的申请不会因委托、撤销或到期而改派。'
export const delegationRules = '同一时段只能委托本部门一名有审批权限的同事，不能转委托或循环委托。受托人是申请人、资格失效或会造成会签、或签人员重复时，仍由原审批人处理，所需票数不变。'

export function canDelegate(user: Pick<Me, 'permissions' | 'roles'> | null): boolean {
  return !!user?.permissions.includes('TASK_HANDLE') && !user.roles.some(r => r.code === 'SYS_ADMIN')
}

interface Options {
  currentUser: () => Me | null
  today: () => string // 两端已有的上海日期工具
  addDays: (date: string, days: number) => string
  isDateString: (date: string) => boolean
  confirmRevoke: (message: string) => Promise<boolean>
  success: (message: string) => void
}

const ongoing = (r: Delegation) => r.status === 'ACTIVE' || r.status === 'SCHEDULED'

export function useDelegations(options: Options) {
  const userId = computed(() => {
    const user = options.currentUser()
    return user && canDelegate(user) ? user.id : null
  })
  const records = ref<Delegation[]>([])
  const candidates = ref<(UserBrief & { label: string })[]>([])
  const state = reactive({
    tab: 'sent' as 'sent' | 'received', editing: false, today: options.today(),
    loading: false, loadingCandidates: false, pending: null as 'create' | number | null,
    listError: '', candidateError: '', error: '',
  })
  const form = reactive({ delegateId: null as number | null, startDate: '', endDate: '', reason: '' })
  // 与服务端 codePointCount 一致，扩展汉字和 emoji 都按一个字符计算。
  const reasonLength = computed(() => Array.from(form.reason.trim()).length)
  const busy = computed(() => state.loading || state.loadingCandidates || state.pending !== null)
  const maxEnd = computed(() => options.addDays(form.startDate || state.today, 89))
  const rows = computed(() => records.value
    .filter(r => (state.tab === 'sent' ? r.delegator : r.delegate).id === userId.value)
    .map(r => ({ ...r, person: state.tab === 'sent' ? r.delegate : r.delegator, revocable: canRevoke(r) })))

  function canRevoke(row: Delegation) {
    return row.delegator.id === userId.value && ongoing(row)
  }

  function changeStart(date: string) {
    form.startDate = date
    if (form.endDate < date || form.endDate > maxEnd.value) form.endDate = date
  }

  function cancelCreate() {
    state.editing = false
    state.error = state.candidateError = ''
    candidates.value = []
    Object.assign(form, { delegateId: null, startDate: '', endDate: '', reason: '' })
  }

  // 关闭页面或切换身份后，未完成的确认框和请求不得作用于新会话。
  let disposed = false
  let owner: number | null = null
  const current = () => owner !== null && owner === userId.value
  onScopeDispose(() => { disposed = true; owner = null })
  watch(userId, () => {
    owner = null
    records.value = []
    cancelCreate()
  }, { flush: 'sync' })

  async function loadList() {
    state.loading = true
    state.listError = ''
    try {
      const data = await me.delegations()
      if (current()) records.value = data
    } catch (e) {
      records.value = []
      if (current()) state.listError = toApiError(e).message
    } finally {
      state.loading = false
    }
  }

  async function loadCandidates() {
    state.loadingCandidates = true
    state.candidateError = ''
    try {
      const data = await me.delegationCandidates()
      if (!current() || !state.editing) return
      const people = data.filter(person => person.id !== userId.value)
      const counts = new Map<string, number>()
      for (const { realName } of people) counts.set(realName, (counts.get(realName) ?? 0) + 1)
      candidates.value = people.map(person => ({
        ...person,
        label: counts.get(person.realName) === 1 ? person.realName : `${person.realName}（编号 ${person.id}）`,
      }))
      // 按 id 保留选择，不能因为刷新后的顺序变化，把委托交给了另一人。
      if (!candidates.value.some(person => person.id === form.delegateId)) form.delegateId = null
    } catch (e) {
      candidates.value = []
      if (current()) state.candidateError = toApiError(e).message
    } finally {
      state.loadingCandidates = false
    }
  }

  function reload() {
    state.today = options.today()
    return Promise.all([loadList(), state.editing && loadCandidates()])
  }

  async function refresh() {
    if (disposed || busy.value || !userId.value) return
    owner = userId.value
    state.error = ''
    await reload()
  }

  async function beginCreate() {
    if (!current() || busy.value || state.listError || state.editing) return
    state.editing = true
    state.tab = 'sent'
    state.today = options.today()
    state.error = ''
    changeStart(state.today)
    await loadCandidates()
  }

  function validate() {
    if (!candidates.value.some(person => person.id === form.delegateId)) return '请选择受托人'
    const { startDate, endDate } = form
    if (!options.isDateString(startDate) || !options.isDateString(endDate)) return '请选择有效的起止日期'
    if (startDate < state.today) return '开始日期不能早于今天（上海时间）'
    if (endDate < startDate) return '结束日期不能早于开始日期'
    if (endDate > maxEnd.value) return '含首尾日期，委托最长为 90 天'
    if (reasonLength.value < 5 || reasonLength.value > 200) return '委托原因需填写 5–200 字，首尾空白不计'
    const overlap = records.value.find(r => ongoing(r) && startDate <= r.endDate && endDate >= r.startDate)
    if (overlap) return overlap.delegator.id === userId.value
      ? `与已发出的委托（${overlap.startDate} 至 ${overlap.endDate}）重叠，请调整日期`
      : `你在 ${overlap.startDate} 至 ${overlap.endDate} 受托审批，不能再转委托`
    return ''
  }

  async function submit() {
    if (!current() || busy.value || !state.editing || state.listError || state.candidateError) return
    state.today = options.today()
    state.error = validate()
    if (state.error || form.delegateId === null) return
    const body = { ...form, delegateId: form.delegateId, reason: form.reason.trim() }
    await save(() => me.createDelegation(body))
  }

  async function revoke(id: number) {
    if (!current() || busy.value || state.editing || state.tab !== 'sent') return
    const row = records.value.find(r => r.id === id)
    if (!row || !canRevoke(row)) return
    await save(() => me.revokeDelegation(id), row)
  }

  async function save(post: () => Promise<void>, row?: Delegation) {
    state.pending = row?.id ?? 'create' // 二次确认期间就锁定操作
    state.error = ''
    try {
      if (row) {
        const message = `确定撤销给${row.delegate.realName}的委托（${row.startDate} 至 ${row.endDate}）吗？已提交的申请不受影响。`
        if (!(await options.confirmRevoke(message)) || !current() || !canRevoke(row)) return
      }
      await post()
      if (!current()) return
      cancelCreate()
      state.tab = 'sent'
      options.success(row ? '委托已撤销' : '委托已创建')
    } catch (e) {
      if (!current()) return
      const err = toApiError(e)
      state.error = err.errors[0]?.message || err.message
    } finally {
      state.pending = null
    }
    // 不依赖 POST 的响应体。冲突或结果不确定也只重读，不自动重试写入。
    await reload()
  }

  return { state, form, rows, candidates, busy, maxEnd, reasonLength, changeStart, refresh, beginCreate, cancelCreate, submit, revoke }
}
