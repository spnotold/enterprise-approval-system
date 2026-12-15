// ⚠ 此文件由 mobile/scripts/sync-lib.mjs 从 frontend/src/lib/invoiceOcr.ts 原样复制生成，请勿手动修改。
// 修改请改 Web 端源文件后执行 npm run sync-lib。
// Web 与移动端共用：识别结果只留在核对面板中，不参与表单的脏检查或保存。
import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue'
import { sessionGeneration } from '@/stores/auth'
import { recognizeInvoice, type InvoiceOcrResult } from './api/invoiceOcr'
import { toApiError } from './http'
import { centsToYuan, formatCents, MAX_ITEM_CENTS, yuanToCents } from './money'
import type { AttachmentMeta } from './types'

interface ExpenseLine {
  key: number
  noInvoice: boolean
  occurDate: string | null
  amountCents: number | null
}

interface Invoice {
  attachment: AttachmentMeta
  invoiceNo: string | null
}

type Patch = Partial<{ invoiceNo: string; occurDate: string; amountCents: number }>

interface Options<Row> {
  rows: () => Row[]
  invoices: (row: Row) => Invoice[]
  disabled: () => boolean
  validDate: (date: string) => boolean
  apply: (row: Row, rowIndex: number, fileIndex: number, patch: Patch) => void
}

function buildReview(result: InvoiceOcrResult) {
  const { invoiceNo, occurDate, amountCents, text } = result
  const amount = amountCents != null && Number.isSafeInteger(amountCents) ? centsToYuan(amountCents) : ''
  // 即使只有一张票也不预选，以免覆盖已填值。
  return {
    text,
    fields: [
      { key: 'invoiceNo' as const, label: '票据号', value: invoiceNo?.trim() ?? '', selected: false },
      { key: 'occurDate' as const, label: '发生日期', value: occurDate ?? '', selected: false },
      { key: 'amountCents' as const, label: '金额（元）', value: amount, selected: false },
    ],
  }
}

const norm = (s: string | null) => (s ?? '').replace(/\s/g, '').toUpperCase()

export function useInvoiceOcr<Row extends ExpenseLine>(opts: Options<Row>) {
  const generation = sessionGeneration()
  // 以请求对象区分取消后重新识别同一文件的两次请求，不使用可能变化的行号或附件下标。
  const active = shallowRef<{ row: Row; fileId: number } | null>(null)
  const review = ref<ReturnType<typeof buildReview> | null>(null)
  const failure = ref('')
  const target = computed(() => {
    if (!active.value || opts.disabled()) return null
    const { row, fileId } = active.value
    const rowIndex = opts.rows().indexOf(row)
    if (rowIndex < 0 || row.noInvoice) return null
    const invoices = opts.invoices(row)
    const fileIndex = invoices.findIndex(v => v.attachment.id === fileId)
    if (fileIndex < 0) return null
    const file = invoices[fileIndex]
    return {
      rowIndex, fileIndex, name: file.attachment.originalName, count: invoices.length,
      current: {
        invoiceNo: file.invoiceNo ?? '',
        occurDate: row.occurDate ?? '',
        amountCents: row.amountCents == null ? '' : `¥${formatCents(row.amountCents)}`,
      },
    }
  })

  function cancel() {
    active.value = null
    review.value = null
    failure.value = ''
  }
  onScopeDispose(cancel)
  watch(target, (now, before) => {
    if (!now) return cancel()
    if (!before || !review.value) return
    // 核对过程中另一个上传完成，或原值被修改，需重新选择受影响的项。
    for (const field of review.value.fields) {
      if (now.current[field.key] !== before.current[field.key] || (field.key !== 'invoiceNo' && now.count !== before.count)) {
        field.selected = false
      }
    }
  }, { flush: 'sync' })

  async function start(rowKey: number, fileId: number) {
    const row = opts.rows().find(r => r.key === rowKey)
    if (!row || opts.disabled() || generation !== sessionGeneration()) return
    if (active.value?.row === row && active.value.fileId === fileId && !failure.value) return
    cancel()
    const request = { row, fileId }
    active.value = request
    if (!target.value) return cancel()
    try {
      const result = await recognizeInvoice(fileId)
      if (active.value !== request) return
      if (generation !== sessionGeneration()) return cancel()
      review.value = buildReview(result)
    } catch (e) {
      if (active.value !== request) return
      if (generation !== sessionGeneration()) return cancel()
      failure.value = toApiError(e).message || '票据识别失败'
    }
  }

  function retry() {
    if (failure.value && active.value) return start(active.value.row.key, active.value.fileId)
  }

  function validate(): Patch | string {
    const t = target.value
    const patch: Patch = {}
    if (!t || !review.value) return ''
    for (const field of review.value.fields) {
      if (!field.selected) continue
      const value = field.value.trim()
      if (field.key === 'invoiceNo') {
        if (!value || value.length > 64 || /[\r\n\t]/.test(value)) return '票据号需填写 1 至 64 个字符，不能换行'
        const duplicate = opts.rows().some((row, i) => !row.noInvoice && opts.invoices(row).some((v, j) =>
          (i !== t.rowIndex || j !== t.fileIndex) && norm(v.invoiceNo) === norm(value),
        ))
        if (duplicate) return '本单已有相同票据号，请核对'
        patch.invoiceNo = value
      } else if (field.key === 'occurDate') {
        if (!opts.validDate(value)) return '请填写有效日期，范围为今天及之前 365 天'
        patch.occurDate = value
      } else {
        const cents = yuanToCents(value)
        if (cents == null || cents <= 0 || cents > MAX_ITEM_CENTS) return '金额须大于 0 且不超过 10 万元，最多两位小数'
        patch.amountCents = cents
      }
    }
    return Object.keys(patch).length ? patch : ''
  }

  const validation = computed(validate)
  function confirm() {
    if (generation !== sessionGeneration()) return cancel()
    const t = target.value
    const patch = validate()
    if (!t || !active.value || typeof patch === 'string') return
    const { row } = active.value
    cancel()
    opts.apply(row, t.rowIndex, t.fileIndex, patch)
  }

  return reactive({
    target, review, failure, start, retry, cancel, confirm,
    error: computed(() => typeof validation.value === 'string' ? validation.value : ''),
    canConfirm: computed(() => typeof validation.value !== 'string'),
  })
}
