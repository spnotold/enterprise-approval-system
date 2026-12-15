package edu.zju.eas.service.file.ocr;

/** 仅供填单时核对，不写入票据或申请。 */
public record InvoiceOcrResult(String invoiceNo, String occurDate, Long amountCents, String text) {
    @Override
    public String toString() {
        return "InvoiceOcrResult[票据内容已隐藏]";
    }
}
