package edu.zju.eas.service.file.ocr;

import edu.zju.eas.response.BizException;
import edu.zju.eas.response.ErrorCode;
import org.springframework.stereotype.Component;

import java.awt.Color;
import java.awt.image.BufferedImage;
import java.awt.image.DataBufferByte;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** 只给本机引擎传解码后的灰度像素；不传文件名、存储地址、应用密钥，也不落盘或记录 stderr。 */
@Component
class Tesseract {
    private static final int MAX_OUTPUT_BYTES = 32 * 1024;

    String recognize(BufferedImage image) {
        var builder = new ProcessBuilder("tesseract", "stdin", "stdout", "-l", "chi_sim+eng", "--psm", "6")
                .redirectError(ProcessBuilder.Redirect.DISCARD);
        builder.environment().clear();
        builder.environment().put("OMP_THREAD_LIMIT", "1");
        try {
            return run(builder.start(), image, Duration.ofSeconds(12));
        } catch (IOException e) {
            throw new BizException(ErrorCode.SERVER_ERROR, "本地票据识别服务不可用，请联系管理员");
        }
    }

    static String run(Process process, BufferedImage image, Duration timeout) {
        // 读写管道也可能阻塞，不能先 readAllBytes 再计时等待子进程。
        var task = new FutureTask<>(() -> {
            try (var out = process.getInputStream()) {
                try (var in = process.getOutputStream()) {
                    writeImage(in, image);
                }
                byte[] bytes = out.readNBytes(MAX_OUTPUT_BYTES + 1);
                if (bytes.length > MAX_OUTPUT_BYTES || process.waitFor() != 0) throw new IOException();
                return new String(bytes, StandardCharsets.UTF_8);
            }
        });
        try {
            Thread worker = new Thread(task, "invoice-ocr-io");
            worker.setDaemon(true);
            worker.start();
            return task.get(timeout.toMillis(), TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            throw new BizException(ErrorCode.SERVER_ERROR, "票据识别超时，请裁剪后重试");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new BizException(ErrorCode.SERVER_ERROR, "票据识别中断，请重试");
        } catch (ExecutionException e) {
            throw new BizException(ErrorCode.SERVER_ERROR, "票据识别失败，请稍后重试或手动填写");
        } finally {
            if (process.isAlive()) process.destroyForcibly();
            task.cancel(true);
        }
    }

    private static void writeImage(OutputStream in, BufferedImage image) throws IOException {
        int w = image.getWidth(), h = image.getHeight();
        var gray = new BufferedImage(w, h, BufferedImage.TYPE_BYTE_GRAY);
        var graphics = gray.createGraphics();
        try {
            graphics.drawImage(image, 0, 0, Color.WHITE, null);
        } finally {
            graphics.dispose();
        }
        // 二进制 PGM：固定长度，不保留元数据或额外帧。
        in.write(("P5\n" + w + " " + h + "\n255\n").getBytes(StandardCharsets.US_ASCII));
        in.write(((DataBufferByte) gray.getRaster().getDataBuffer()).getData());
    }
}
