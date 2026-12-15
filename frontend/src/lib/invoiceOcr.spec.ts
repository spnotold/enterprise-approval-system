import { effectScope, reactive, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InvoiceOcrResult } from './api/invoiceOcr'
import { addDays, isDateString } from './datetime'
import { emptyExpenseItem, expenseItemToInput } from './formModels'
import { useInvoiceOcr } from './invoiceOcr'

const { post, session } = vi.hoisted(() => ({ post: vi.fn(), session: vi.fn() }))
vi.mock('./http', () => ({ http: { post }, toApiError: (e: Error) => e }))
vi.mock('@/stores/auth', () => ({ sessionGeneration: session }))

const today = '2026-12-15'
const result: InvoiceOcrResult = { invoiceNo: '00123', occurDate: today, amountCents: 105, text: '票号 00123\n含税 1.05 元' }
const invoice = (id: number) => ({
  attachment: { id, originalName: `${id}.pdf`, contentType: 'application/pdf', sizeBytes: 90, sha256: `sha${id}`, createdAt: '' },
  invoiceNo: `旧${id}`,
})
function pending() {
  let resolve!: (r: InvoiceOcrResult) => void
  let reject!: (e: Error) => void
  post.mockReturnValueOnce(new Promise<InvoiceOcrResult>((ok, fail) => { resolve = ok; reject = fail }))
  return { resolve, reject }
}

let scope: ReturnType<typeof effectScope>
beforeEach(() => {
  scope = effectScope()
  session.mockReset().mockReturnValue(1)
  post.mockReset().mockResolvedValue(result)
})
afterEach(() => scope.stop())

function setup() {
  const rows = reactive([emptyExpenseItem(), emptyExpenseItem()])
  const row = rows[1]
  rows[0].invoices.push(invoice(1))
  row.invoices.push(invoice(2), invoice(3))
  row.amountCents = 5678
  row.occurDate = '2026-10-10'
  const busy = ref(false)
  const apply = vi.fn()
  const ocr = scope.run(() => useInvoiceOcr({
    rows: () => rows,
    invoices: r => r.invoices,
    disabled: () => busy.value,
    validDate: date => isDateString(date) && date >= addDays(today, -365) && date <= today,
    apply,
  }))!
  return { rows, row, busy, apply, ocr }
}

describe('报销票据识别', () => {
  it('手动空请求体识别，原文与编辑结果不进草稿，确认时仅回填勾选项', async () => {
    const { row, apply, ocr } = setup()
    const before = expenseItemToInput(row)
    expect(post).not.toHaveBeenCalled()
    await ocr.start(row.key, 3)
    expect(post.mock.calls).toEqual([['/files/3/invoice-ocr']])
    expect(ocr.target).toMatchObject({ name: '3.pdf', count: 2, current: { invoiceNo: '旧3', amountCents: '¥56.78' } })
    expect(ocr.review?.text).toBe(result.text)
    expect(ocr.review?.fields.map(f => f.value)).toEqual(['00123', today, '1.05'])
    expect(ocr.review?.fields.every(f => !f.selected)).toBe(true)
    ocr.confirm()
    expect(apply).not.toHaveBeenCalled()
    const [no, , amount] = ocr.review!.fields
    no.value = ' 00999 '
    no.selected = amount.selected = true
    amount.value = '10.01'
    expect(expenseItemToInput(row)).toEqual(before)
    expect(ocr.canConfirm).toBe(true)
    ocr.confirm()
    ocr.confirm()
    expect(apply).toHaveBeenCalledOnce()
    expect(apply).toHaveBeenCalledWith(row, 1, 1, { invoiceNo: '00999', amountCents: 1001 })
    expect(ocr.target).toBeNull()
    expect(ocr.review).toBeNull()
  })

  it('未识别的字段不能清空原值，允许补填；选中项全部校验通过才回填', async () => {
    const { row, apply, ocr } = setup()
    post.mockResolvedValueOnce({ invoiceNo: null, occurDate: null, amountCents: null, text: '' })
    await ocr.start(row.key, 2)
    const fields = ocr.review!.fields
    expect(fields.map(f => f.value)).toEqual(['', '', ''])
    const invalid = [
      ['', '   ', '1'.repeat(65), '旧 1', '旧3', '123\n456'],
      ['', '2026-02-30', '12/05/2026', addDays(today, 1), addDays(today, -366)],
      ['', '-1', '0', '1.001', '2e3', '1,000', '100000.01'],
    ]
    for (const [i, field] of fields.entries()) {
      field.selected = true
      for (const value of invalid[i]) {
        field.value = value
        expect(ocr.error).not.toBe('')
        expect(ocr.canConfirm).toBe(false)
        ocr.confirm()
        expect(apply).not.toHaveBeenCalled()
      }
      field.value = ['新票', addDays(today, -365), '100000.00'][i]
    }
    fields[0].selected = false
    ocr.confirm()
    expect(apply).toHaveBeenCalledWith(row, 1, 0, { occurDate: addDays(today, -365), amountCents: 10000000 })
  })

  it('前一行及前一张票删除后按当前下标回填；票数、已有值变化时重新勾选', async () => {
    const { rows, row, apply, ocr } = setup()
    const request = ocr.start(row.key, 3)
    rows.shift()
    row.invoices.shift()
    await request
    const [no, date, amount] = ocr.review!.fields
    no.selected = date.selected = amount.selected = true
    row.invoices.push(invoice(4))
    expect([no.selected, date.selected, amount.selected]).toEqual([true, false, false])
    amount.selected = true
    row.amountCents = 1299
    expect(amount.selected).toBe(false)
    ocr.confirm()
    expect(apply).toHaveBeenCalledWith(row, 0, 0, { invoiceNo: '00123' })
  })

  it('连点只发一次；切换、取消再识别同一文件后，旧成功与旧错误都丢弃', async () => {
    const { row, ocr, apply } = setup()
    const a = pending(), b = pending()
    const one = ocr.start(row.key, 2)
    await ocr.start(row.key, 2)
    expect(post).toHaveBeenCalledOnce()
    const two = ocr.start(row.key, 3)
    ocr.cancel()
    await ocr.start(row.key, 3)
    a.reject(new Error('旧错误'))
    b.resolve({ ...result, text: '旧结果' })
    await Promise.all([one, two])
    expect(post).toHaveBeenCalledTimes(3)
    expect(ocr.failure).toBe('')
    expect(ocr.review?.text).toBe(result.text)
    expect(apply).not.toHaveBeenCalled()
  })

  it.each(['移除附件', '改为无票', '删除明细', '重载草稿', '保存完成', '切换账号', '卸载页面'])('%s 后不再展示晚到结果', async action => {
    const { rows, row, busy, apply, ocr } = setup()
    const request = ocr.start(row.key, 2)
    if (action === '移除附件') row.invoices.splice(0, 1)
    if (action === '改为无票') row.noInvoice = true
    if (action === '删除明细') rows.pop()
    if (action === '重载草稿') rows[1] = { ...row }
    if (action === '保存完成') { busy.value = true; busy.value = false }
    if (action === '切换账号') session.mockReturnValue(2)
    if (action === '卸载页面') scope.stop()
    await request
    ocr.confirm()
    expect(ocr.target).toBeNull()
    expect(ocr.review).toBeNull()
    expect(apply).not.toHaveBeenCalled()
  })

  it('失败可重试，核对时移除文件后旧确认无效', async () => {
    const { row, ocr, apply } = setup()
    post.mockRejectedValueOnce(new Error('暂时无法识别'))
    await ocr.start(row.key, 2)
    expect(ocr.failure).toBe('暂时无法识别')
    await ocr.retry()
    expect(ocr.failure).toBe('')
    ocr.review!.fields[0].selected = true
    const oldConfirm = ocr.confirm
    row.invoices = []
    oldConfirm()
    expect(ocr.target).toBeNull()
    expect(apply).not.toHaveBeenCalled()
  })
})
