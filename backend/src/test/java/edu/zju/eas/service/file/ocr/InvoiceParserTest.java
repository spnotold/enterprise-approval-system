package edu.zju.eas.service.file.ocr;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;

class InvoiceParserTest {
    @Test
    void normalizesForMatchingOnlyAndPrefersGrossTotal() {
        String text = """
                发票代码：123456789012 发 票 号 码：００３３２０００００ ００１２３４５６７８
                开 票 日 期：2024 年 2 月 29 日
                合计 ￥1000.00  ￥130.01
                价 税 合 计（大写）壹仟壹佰叁拾元零壹分 （小 写）￥ 1, 130 . 01""";
        assertThat(InvoiceParser.parse(text)).isEqualTo(
                new InvoiceOcrResult("00332000000012345678", "2024-02-29", 113001L, text));
    }

    @Test
    void grossOverridesUntaxedValuesButConflictingTotalsAreAmbiguous() {
        String net = "不含税金额：100.00\n税额合计：13.00\n";
        assertThat(InvoiceParser.parse(net).amountCents()).isNull();
        String gross = net + "金额（小写）100.00\n价税合计：113.00";
        assertThat(InvoiceParser.parse(gross).amountCents()).isEqualTo(11300L);
        assertThat(InvoiceParser.parse(gross + "\n价税合计：114.00").amountCents()).isNull();
    }

    @Test
    void englishDateAndTotalIgnoreDueDateAndSubtotal() {
        String text = "Invoice No. INV-2026-001\nInvoice Date: 2026/3/6\nDue Date: 2026-04-02\n"
                + "Subtotal $9.00\nTax $1.01\nGrand Total: USD $10.01";
        assertThat(InvoiceParser.parse(text)).isEqualTo(
                new InvoiceOcrResult("INV-2026-001", "2026-03-06", 1001L, text));
    }

    @ParameterizedTest
    @ValueSource(strings = {"February 29, 2024", "29 FEB 2024", "29 February 2024", "Feb 29, 2024"})
    void supportsNamedMonths(String date) {
        assertThat(InvoiceParser.parse("Issue Date: " + date).occurDate()).isEqualTo("2024-02-29");
    }

    @Test
    void extractsAcrossLineBreaksAndKeepsLeadingZeros() {
        String text = "发票号：\n00000391 开票日期: 2025.09.21\n金额: 120\n价税合计:\n¥ 129.9元";
        assertThat(InvoiceParser.parse(text)).isEqualTo(new InvoiceOcrResult("00000391", "2025-09-21", 12990L, text));
        assertThat(InvoiceParser.parse("Receipt #12345\nDate: 2026-01-01\nTOTAL: $0.01").amountCents()).isEqualTo(1L);
    }

    @ParameterizedTest
    @ValueSource(strings = {"-42.00", "0.00", "12.345", "¥-22", "12,34.50", "(30.20)", "9999999999999999999",
            "100.00 13.00", "10%", "¥100O.01", "不详"})
    void doesNotRoundOrFallBackToSubtotal(String invalid) {
        assertThat(InvoiceParser.parse("合计: 50.00\n价税合计: " + invalid).amountCents()).isNull();
    }

    @Test
    void leavesInvalidUnlabelledAndAmbiguousValuesNull() {
        for (String text : new String[]{"", "发票代码 201234567890 税号 123456789012345678 单价 ¥12.34",
                "Due Date: 2026-01-01\nSub Total: $123.45\nTax Total: 9.00",
                "发票号码: 123456789012345678901\n开票日期：2025年2月29日",
                "发票号: 10010001 日期: 2023-01-02 合计: 10\n发票号: 10010002 日期: 2023-01-03 合计: 11"}) {
            assertThat(InvoiceParser.parse(text)).isEqualTo(new InvoiceOcrResult(null, null, null, text));
        }
    }

    @Test
    void parsesBeyondExcerptAndDoesNotSplitUnicode() {
        String prefix = "一".repeat(1999) + "🌟";
        var result = InvoiceParser.parse(prefix + "末尾\nTOTAL: 101");
        assertThat(result.text()).isEqualTo(prefix);
        assertThat(result.amountCents()).isEqualTo(10100L);
    }
}
