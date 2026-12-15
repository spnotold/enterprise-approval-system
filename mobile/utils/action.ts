// 状态流转类操作（提交、撤回、催办、批准、驳回）的公共流程：
// 幂等键在用户打开确认框时生成；网络异常或“相同请求处理中”时询问重试，重试复用同一个键。
import { api } from '@/lib/api'
import type { ApplicationDetail } from '@/lib/types'
import { newIdemKey } from '@/lib/idem'
import { toApiError } from '@/lib/http'
import { confirm, hideLoading, loading, toast } from './feedback'
import { fmtDateTime, parseTime } from './time'

/**
 * 执行带幂等键的请求。业务失败时抛出 ApiError；用户放弃重试时返回 null。
 */
export async function runIdempotent<T>(
  idemKey: string,
  call: (key: string) => Promise<T>,
  loadingText = '处理中',
): Promise<T | null> {
  for (;;) {
    loading(loadingText)
    try {
      const r = await call(idemKey)
      hideLoading()
      return r
    } catch (err) {
      hideLoading()
      const e = toApiError(err)
      if (e.isNetwork || e.code === 40903) {
        const again = await confirm({
          title: '操作未完成',
          content: e.code === 40903 ? '相同请求仍在处理中，是否稍后重试？' : '网络异常，是否重试？重试不会重复执行。',
          confirmText: '重试',
        })
        if (again) continue
        return null
      }
      throw e
    }
  }
}

/** 以后台当前节点的下次可催办时间为准，不从上次操作起再算四小时。 */
export async function urgeApplication(d: ApplicationDetail): Promise<void> {
  const next = d.urgeNextAllowedAt
  if (next && (parseTime(next) ?? 0) > Date.now()) {
    toast(`当前节点已催办，${fmtDateTime(next)} 后可再次催办`)
    return
  }
  const key = newIdemKey()
  if (!(await confirm({ title: '催办', content: '提醒当前审批人尽快处理？同一节点每个 4 小时时段只能催办一次。' }))) return
  const r = await runIdempotent(key, (k) => api.applications.urge(d.id, k), '发送中')
  if (!r) return
  d.urgeNextAllowedAt = r.nextAllowedAt
  if (r.urged) toast('已提醒审批人', 'success')
  else toast(r.nextAllowedAt ? `当前节点已催办，${fmtDateTime(r.nextAllowedAt)} 后可再次催办` : '暂时不能催办')
}
