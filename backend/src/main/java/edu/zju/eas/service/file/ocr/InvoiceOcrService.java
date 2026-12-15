package edu.zju.eas.service.file.ocr;

import edu.zju.eas.model.common.Attachment;
import edu.zju.eas.repository.AttachmentMapper;
import edu.zju.eas.response.BizException;
import edu.zju.eas.response.ErrorCode;
import edu.zju.eas.security.CurrentUser;
import edu.zju.eas.security.RateLimiter;
import edu.zju.eas.service.file.FileService;
import edu.zju.eas.service.file.StorageService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.util.concurrent.Semaphore;

@Service
@RequiredArgsConstructor
public class InvoiceOcrService {
    private final AttachmentMapper attachments;
    private final StorageService storage;
    private final RateLimiter rateLimiter;
    private final InvoiceTextExtractor extractor;
    private final Semaphore slots = new Semaphore(2);

    public InvoiceOcrResult recognize(Long id, CurrentUser user) {
        rateLimiter.check("invoice-ocr:" + user.id(), 10);
        Attachment file = attachments.editableInvoice(id, user.id());
        if (file == null) throw BizException.notFound();
        if (!slots.tryAcquire()) {
            throw new BizException(ErrorCode.RATE_LIMITED, "票据识别繁忙，请稍后再试");
        }
        try {
            String text = extractor.extract(read(file), file.getContentType());
            // 识别期间不持有数据库锁或事务；若已提交或失去权限，不再返回票据原文。
            if (attachments.editableInvoice(id, user.id()) == null) throw BizException.notFound();
            return InvoiceParser.parse(text);
        } finally {
            slots.release();
        }
    }

    private byte[] read(Attachment file) {
        try (var in = storage.get(file.getStorageKey())) {
            byte[] bytes = in.readNBytes((int) FileService.MAX_BYTES + 1);
            if (bytes.length > FileService.MAX_BYTES) throw new BizException(ErrorCode.FILE_TOO_LARGE);
            if (bytes.length != file.getSizeBytes()) throw new IOException();
            return bytes;
        } catch (IOException | StorageService.StorageException e) {
            throw new BizException(ErrorCode.SERVER_ERROR, "读取票据失败，请稍后重试");
        }
    }
}
