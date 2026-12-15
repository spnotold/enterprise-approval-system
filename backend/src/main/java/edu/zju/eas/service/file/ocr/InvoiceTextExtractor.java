package edu.zju.eas.service.file.ocr;

import edu.zju.eas.response.BizException;
import edu.zju.eas.response.ErrorCode;
import lombok.RequiredArgsConstructor;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.graphics.image.PDImage;
import org.apache.pdfbox.rendering.ImageType;
import org.apache.pdfbox.rendering.PDFRenderer;
import org.apache.pdfbox.rendering.PageDrawer;
import org.apache.pdfbox.rendering.PageDrawerParameters;
import org.apache.pdfbox.text.PDFTextStripper;
import org.apache.pdfbox.text.TextPosition;
import org.springframework.stereotype.Component;

import javax.imageio.ImageIO;
import javax.imageio.stream.MemoryCacheImageInputStream;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.StringJoiner;

@Component
@RequiredArgsConstructor
class InvoiceTextExtractor {
    private static final int MAX_PAGES = 2;
    private static final int MAX_SOURCE_PIXELS = 20_000_000;
    private static final int MAX_OCR_PIXELS = 8_000_000;
    private static final float PDF_SCALE = 200f / 72;
    private final Tesseract tesseract;

    String extract(byte[] bytes, String contentType) {
        try {
            return switch (contentType) {
                case "image/jpeg", "image/png" -> tesseract.recognize(decode(bytes, contentType));
                case "application/pdf" -> pdf(bytes);
                default -> throw new BizException(ErrorCode.FILE_TYPE_NOT_ALLOWED, "仅支持 JPEG、PNG、PDF 票据");
            };
        } catch (BizException e) {
            throw e;
        } catch (IOException | RuntimeException e) {
            // 解码器的异常可能包含票面内容，不能透传或记入日志。
            throw new BizException(ErrorCode.BIZ_RULE, "票据文件无法解析，请换用清晰的图片或 PDF");
        }
    }

    private static BufferedImage decode(byte[] bytes, String type) throws IOException {
        var reader = ImageIO.getImageReadersByMIMEType(type).next();
        try (var input = new MemoryCacheImageInputStream(new ByteArrayInputStream(bytes))) {
            reader.setInput(input, true, true);
            int w = reader.getWidth(0), h = reader.getHeight(0);
            checkSize(w, h, MAX_SOURCE_PIXELS); // 在解码、分配像素缓冲区之前检查
            var param = reader.getDefaultReadParam();
            if ((long) w * h > MAX_OCR_PIXELS) param.setSourceSubsampling(2, 2, 0, 0);
            return reader.read(0, param);
        } finally {
            reader.dispose();
        }
    }

    private String pdf(byte[] bytes) throws IOException {
        try (PDDocument doc = Loader.loadPDF(bytes)) {
            if (doc.isEncrypted() || doc.getNumberOfPages() < 1 || doc.getNumberOfPages() > MAX_PAGES) {
                throw new BizException(ErrorCode.BIZ_RULE, "请使用不超过 " + MAX_PAGES + " 页的未加密票据 PDF");
            }
            var pages = new StringJoiner("\n");
            for (int i = 0; i < doc.getNumberOfPages(); i++) {
                var stripper = new LimitedStripper();
                stripper.setSortByPosition(true);
                stripper.setStartPage(i + 1);
                stripper.setEndPage(i + 1);
                String text = stripper.getText(doc).strip();
                PDPage page = doc.getPage(i);
                if (needsOcr(page, text)) {
                    var box = page.getCropBox();
                    checkSize((int) Math.ceil(box.getWidth() * PDF_SCALE),
                            (int) Math.ceil(box.getHeight() * PDF_SCALE), MAX_OCR_PIXELS);
                    var renderer = new LimitedRenderer(doc);
                    text = tesseract.recognize(renderer.renderImage(i, PDF_SCALE, ImageType.GRAY));
                }
                pages.add(text);
            }
            return pages.toString();
        }
    }

    private static boolean needsOcr(PDPage page, String text) {
        if (text.isBlank()) return true;
        // 扫描软件可能只给整页图片加了页码或水印，不能把这类 PDF 当作已有票据文本层。
        if (text.chars().filter(Character::isDigit).limit(4).count() >= 4) return false;
        var resources = page.getResources();
        if (resources == null) return false;
        for (var name : resources.getXObjectNames()) {
            if (resources.isImageXObject(name)) return true;
        }
        return false;
    }

    private static void checkSize(int width, int height, long remainingPixels) {
        if (width <= 0 || height <= 0 || width > 10_000 || height > 10_000 || (long) width * height > remainingPixels) {
            throw new BizException(ErrorCode.BIZ_RULE, "票据图片尺寸异常或过大，请缩小后重试");
        }
    }

    /** 在 PDFBox 缓存全部字形、排序之前就限制文本层的大小。 */
    private static class LimitedStripper extends PDFTextStripper {
        private int remaining = 16_384;

        @Override
        protected void processTextPosition(TextPosition text) {
            remaining -= Math.max(1, text.getUnicode().length());
            if (remaining < 0) throw new BizException(ErrorCode.BIZ_RULE, "票据文字过多，请拆分后重试");
            super.processTextPosition(text);
        }
    }

    /** 页面很小也可能嵌有超大扫描图，对每页实际绘制的图片再做总量限制。 */
    private static class LimitedRenderer extends PDFRenderer {
        LimitedRenderer(PDDocument doc) {
            super(doc);
            setSubsamplingAllowed(true);
        }

        @Override
        protected PageDrawer createPageDrawer(PageDrawerParameters params) throws IOException {
            return new PageDrawer(params) {
                private long remaining = MAX_SOURCE_PIXELS;

                @Override
                public void drawImage(PDImage image) throws IOException {
                    checkSize(image.getWidth(), image.getHeight(), remaining);
                    remaining -= (long) image.getWidth() * image.getHeight();
                    super.drawImage(image);
                }
            };
        }
    }
}
