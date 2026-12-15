package edu.zju.eas.service.file.ocr;

import edu.zju.eas.response.BizException;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;

import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.OutputStream;
import java.time.Duration;
import java.util.concurrent.CountDownLatch;

import static edu.zju.eas.service.file.ocr.InvoiceFixtures.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

class InvoiceTextExtractorTest {
    private final Tesseract engine = mock(Tesseract.class);
    private final InvoiceTextExtractor extractor = new InvoiceTextExtractor(engine);

    @Test
    void textLayerBypassesEngine() throws Exception {
        assertThat(extractor.extract(textPdf(ENGLISH), "application/pdf")).contains(ENGLISH);
        verifyNoInteractions(engine);
    }

    @Test
    void imageAndScanAreDecodedBeforeOcr() throws Exception {
        var picture = image("SansSerif", ENGLISH);
        when(engine.recognize(any(BufferedImage.class))).thenReturn("识别内容");
        for (String format : new String[]{"jpeg", "png"}) {
            assertThat(extractor.extract(encode(picture, format), "image/" + format)).isEqualTo("识别内容");
        }
        assertThat(extractor.extract(scan(picture), "application/pdf")).isEqualTo("识别内容");
        assertThat(extractor.extract(scan(picture, "Page 1"), "application/pdf")).isEqualTo("识别内容");
        verify(engine, times(4)).recognize(any(BufferedImage.class));
    }

    @Test
    void rejectsUnreadableAndOversizedInputsBeforeOcr() throws Exception {
        assertThatThrownBy(() -> extractor.extract(new byte[]{1}, "image/jpeg")).isInstanceOf(BizException.class);
        assertThatThrownBy(() -> extractor.extract(new byte[]{1}, "image/gif")).hasMessageContaining("仅支持");
        assertThatThrownBy(() -> extractor.extract(textPdf("A".repeat(16_385)), "application/pdf"))
                .hasMessageContaining("文字过多");
        var wide = new BufferedImage(10_001, 1, BufferedImage.TYPE_BYTE_GRAY);
        assertThatThrownBy(() -> extractor.extract(encode(wide, "png"), "image/png")).hasMessageContaining("尺寸");
        assertThatThrownBy(() -> extractor.extract(scan(wide), "application/pdf")).hasMessageContaining("尺寸");
        try (var doc = new PDDocument()) {
            doc.addPage(new PDPage(new PDRectangle(2000, 2000)));
            assertThatThrownBy(() -> extractor.extract(save(doc), "application/pdf")).hasMessageContaining("尺寸");
            doc.addPage(new PDPage());
            doc.addPage(new PDPage());
            assertThatThrownBy(() -> extractor.extract(save(doc), "application/pdf")).hasMessageContaining("页");
        }
        verifyNoInteractions(engine);
    }

    @Test
    void timeoutAndOutputOverflowStopTheProcess() throws Exception {
        var picture = image("SansSerif", ENGLISH);
        Process process = mock(Process.class);
        when(process.isAlive()).thenReturn(true);
        when(process.getOutputStream()).thenAnswer(invocation -> OutputStream.nullOutputStream());
        when(process.getInputStream()).thenReturn(new ByteArrayInputStream(new byte[32 * 1024 + 1]),
                new ByteArrayInputStream(new byte[0]));
        when(process.waitFor()).thenAnswer(invocation -> { new CountDownLatch(1).await(); return 0; });
        assertThatThrownBy(() -> Tesseract.run(process, picture, Duration.ofSeconds(2))).hasMessageContaining("失败");
        assertThatThrownBy(() -> Tesseract.run(process, picture, Duration.ofMillis(100))).hasMessageContaining("超时");
        verify(process, times(2)).destroyForcibly();
    }

    /** 安装 tesseract、chi_sim、eng 和中英文字体后用 -Deas.ocr.live=true 验证真实识别，不访问网络。 */
    @Test
    @EnabledIfSystemProperty(named = "eas.ocr.live", matches = "true")
    void realOfflineImagesAndScannedPdf() throws Exception {
        var local = new InvoiceTextExtractor(new Tesseract());
        var english = image("DejaVu Sans", ENGLISH);
        for (String text : new String[]{local.extract(encode(english, "jpeg"), "image/jpeg"),
                local.extract(scan(english), "application/pdf")}) {
            assertThat(InvoiceParser.parse(text)).isEqualTo(new InvoiceOcrResult("INV-2026-001", "2026-11-22", 12345L, text.strip()));
        }
        var chinese = image("Noto Sans CJK SC", "发票号码：24332000000012345678", "开票日期：2026年12月01日", "价税合计：¥1,130.00");
        String text = local.extract(encode(chinese, "png"), "image/png");
        assertThat(InvoiceParser.parse(text)).isEqualTo(new InvoiceOcrResult("24332000000012345678", "2026-12-01", 113000L, text.strip()));
    }
}
