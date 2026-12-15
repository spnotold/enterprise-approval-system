import type { ActionResult, ApplicationDetail, ApprovalLogView, FlowNodeView, TaskStatus, TaskView } from '@/lib/types'
import { APP_STATUS_LABEL, NODE_MODE_LABEL } from '@/lib/labels'

/** 转办、部分会签和流转到下一步都可能不改变申请状态。不能从日志的前后状态反推节点。 */
export function logStatusChange({ fromStatus, toStatus }: Pick<ApprovalLogView, 'fromStatus' | 'toStatus'>): string {
  if (!toStatus) return '—'
  if (fromStatus === toStatus && toStatus === 'IN_APPROVAL') return '仍在审批中'
  if (!fromStatus || fromStatus === toStatus) return APP_STATUS_LABEL[toStatus]
  return `${APP_STATUS_LABEL[fromStatus]} → ${APP_STATUS_LABEL[toStatus]}`
}

/** 操作结果里的名单是当前待处理人，也可能是同一节点剩下的会签人。 */
export function approvalFeedback({ status, currentNode }: Pick<ActionResult, 'status' | 'currentNode'>, handledSeq: number | null): string {
  if (status === 'REJECTED') return '已驳回'
  if (status === 'APPROVED') return '已同意，审批流程结束'
  if (status !== 'IN_APPROVAL') return APP_STATUS_LABEL[status]
  if (!currentNode || handledSeq === null || currentNode.seq < handledSeq) return '已同意，申请仍在审批中'
  const names = currentNode.assigneeName?.trim()
  if (currentNode.seq === handledSeq) return `已同意，等待${names || '其他审批人'}会签`
  return `已同意，已流转至${currentNode.name}${names ? `（${names}）` : ''}`
}

export function taskCommentLabel(status: TaskStatus): string {
  if (status === 'TRANSFERRED') return '转办原因'
  if (status === 'REJECTED') return '驳回理由'
  return '意见'
}

/** 跳过的节点不分配审批人，未到达的节点也没有会签进度。 */
export function signProgress(node: FlowNodeView): string | null {
  if (!node.effective || node.status === 'SKIPPED' || node.status === 'NOT_REACHED' || node.mode === 'SINGLE') return null
  if (node.status === 'WAITING' || (node.status === 'CANCELED' && !node.activatedAt)) return NODE_MODE_LABEL[node.mode]
  if (node.mode === 'COUNTERSIGN') {
    const total = node.requiredCount || node.candidates.length
    return total ? `会签 ${node.approvedCount ?? 0}/${total}` : NODE_MODE_LABEL.COUNTERSIGN
  }
  const count = node.candidates.length
  if (count === 1) return '或签（1 人）'
  return count ? `或签（${count} 人中任一人）` : NODE_MODE_LABEL.OR_SIGN
}

/** 仅从服务端返回的节点和待办描述当前状态，不推断操作权限。 */
export function detailStatusSentence(detail: Pick<ApplicationDetail, 'status' | 'flow' | 'currentNodeSeq'>, canCopy = false): string {
  if (detail.status === 'APPROVED') return '已通过'
  if (detail.status === 'REJECTED') return canCopy ? '已驳回，可复制并修改后重新提交' : '已驳回'
  if (detail.status === 'WITHDRAWN') return canCopy ? '已撤回，可复制并修改后重新提交' : '已撤回'
  if (detail.status === 'DRAFT') return '草稿，尚未提交'
  const node = detail.flow?.nodes.find((node) => node.seq === detail.currentNodeSeq && node.status === 'ACTIVE')
    ?? detail.flow?.nodes.find((node) => node.status === 'ACTIVE')
  if (!node) return '审批中，等待处理'
  const pending = node.tasks.filter((task) => task.status === 'PENDING').map((task) => task.assignee.realName)
  const names = [...new Set(pending.length ? pending : node.candidates.length ? node.candidates.map((user) => user.realName) : node.assignee ? [node.assignee.realName] : [])]
  return `轮到${node.name}，${names.length ? `处理人 ${names.join('、')}` : '待分配处理人'}`
}

const LIST_NAMES: Record<string, string> = {
  '/tasks/pending': '我的待办',
  '/tasks/done': '我的已办',
  '/applications/mine': '我的申请',
  '/dept/applications': '部门申请',
  '/applications/granted': '授权申请',
  '/': '工作台',
  '/apply': '发起申请',
}

/** 返回按钮仍使用浏览器后退，只在真实返回目标明确时说明列表名。 */
export function detailBackLabel(backPath: unknown): string {
  if (typeof backPath !== 'string') return '返回'
  const name = LIST_NAMES[backPath.split(/[?#]/)[0] ?? '']
  return name ? `返回${name}` : '返回'
}

/** 激活时间优先；历史记录缺失时使用待办创建时间，未来或无效时间不显示等待天数。 */
export function signatureWaitDays(node: Pick<FlowNodeView, 'activatedAt'>, pending: Pick<TaskView, 'createdAt'>[], now = Date.now()): number | null {
  const startedAt = node.activatedAt ?? pending[0]?.createdAt
  if (!startedAt) return null
  const elapsed = now - Date.parse(startedAt)
  return Number.isFinite(elapsed) && elapsed >= 0 ? Math.floor(elapsed / 86_400_000) : null
}
