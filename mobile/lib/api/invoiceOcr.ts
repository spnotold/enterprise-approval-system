// ⚠ 此文件由 mobile/scripts/sync-lib.mjs 从 frontend/src/lib/api/invoiceOcr.ts 原样复制生成，请勿手动修改。
// 修改请改 Web 端源文件后执行 npm run sync-lib。
import { http } from '../http'

export interface InvoiceOcrResult {
  invoiceNo: string | null
  occurDate: string | null
  amountCents: number | null
  text: string
}

/** 仅在用户点击识别时调用，不修改票据或报销单。 */
export function recognizeInvoice(id: number) {
  return http.post<InvoiceOcrResult>(`/files/${id}/invoice-ocr`)
}
