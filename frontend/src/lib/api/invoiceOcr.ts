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
