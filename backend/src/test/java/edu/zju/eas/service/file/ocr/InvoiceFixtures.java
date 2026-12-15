package edu.zju.eas.service.file.ocr;

import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDPageContentStream;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.apache.pdfbox.pdmodel.font.PDType1Font;
import org.apache.pdfbox.pdmodel.font.Standard14Fonts;
import org.apache.pdfbox.pdmodel.graphics.image.LosslessFactory;

import javax.imageio.ImageIO;
import javax.imageio.stream.MemoryCacheImageOutputStream;
import java.awt.Color;
import java.awt.Font;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;

/** 测试全部使用内存生成的合成票据。 */
final class InvoiceFixtures {
    static final String[] ENGLISH = {"Invoice No: INV-2026-001", "Invoice Date: 2026-11-22", "Total: $123.45"};

    static byte[] textPdf(String... lines) throws IOException {
        try (var doc = new PDDocument()) {
            var page = new PDPage();
            doc.addPage(page);
            try (var stream = new PDPageContentStream(doc, page)) {
                stream.beginText();
                stream.setFont(new PDType1Font(Standard14Fonts.FontName.HELVETICA), 16);
                stream.newLineAtOffset(30, 650);
                for (String line : lines) {
                    stream.showText(line);
                    stream.newLineAtOffset(0, -25);
                }
                stream.endText();
            }
            return save(doc);
        }
    }

    static BufferedImage image(String font, String... lines) {
        var image = new BufferedImage(1280, 400, BufferedImage.TYPE_INT_RGB);
        var g = image.createGraphics();
        try {
            g.setColor(Color.WHITE);
            g.fillRect(0, 0, image.getWidth(), image.getHeight());
            g.setColor(Color.BLACK);
            g.setFont(new Font(font, Font.PLAIN, 48));
            for (int i = 0; i < lines.length; i++) g.drawString(lines[i], 55, 90 + i * 90);
        } finally {
            g.dispose();
        }
        return image;
    }

    static byte[] encode(BufferedImage image, String format) throws IOException {
        var bytes = new ByteArrayOutputStream();
        try (var output = new MemoryCacheImageOutputStream(bytes)) {
            ImageIO.write(image, format, output);
        }
        return bytes.toByteArray();
    }

    static byte[] scan(BufferedImage image, String... watermark) throws IOException {
        try (var doc = new PDDocument()) {
            var page = new PDPage(new PDRectangle(640, 200));
            doc.addPage(page);
            try (var stream = new PDPageContentStream(doc, page)) {
                stream.drawImage(LosslessFactory.createFromImage(doc, image), 0, 0, 640, 200);
                for (String label : watermark) {
                    stream.beginText();
                    stream.setFont(new PDType1Font(Standard14Fonts.FontName.HELVETICA), 8);
                    stream.showText(label);
                    stream.endText();
                }
            }
            return save(doc);
        }
    }

    static byte[] save(PDDocument doc) throws IOException {
        var bytes = new ByteArrayOutputStream();
        doc.save(bytes);
        return bytes.toByteArray();
    }
}
