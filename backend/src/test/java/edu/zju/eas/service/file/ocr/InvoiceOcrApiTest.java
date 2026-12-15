package edu.zju.eas.service.file.ocr;

import edu.zju.eas.IntegrationTestBase;
import edu.zju.eas.security.RateLimiter;
import edu.zju.eas.service.file.StorageService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MvcResult;

import java.io.ByteArrayInputStream;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static edu.zju.eas.service.file.ocr.InvoiceFixtures.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

class InvoiceOcrApiTest extends IntegrationTestBase {
    private static final String OWNER = "rd_emp_wang";
    private static final String OTHER = "rd_emp_chen";
    @Autowired RateLimiter limits;

    @AfterEach
    void resetLimiter() {
        limits.reset();
    }

    @Test
    void tempAndEditableInvoiceAreReadOnlyAndSubmitEndsAccess() throws Exception {
        long file = upload(textPdf(ENGLISH), "EXPENSE_INVOICE");
        verify(storage, never()).get(any()); // 上传不触发识别
        var response = ocr(file, OWNER);
        assertThat(response.getResponse().getHeader("Cache-Control")).contains("no-store");
        var result = data(response);
        assertThat(result.size()).isEqualTo(4);
        assertThat(result.get("invoiceNo").asText()).isEqualTo("INV-2026-001");
        assertThat(result.get("occurDate").asText()).isEqualTo("2026-11-22");
        assertThat(result.get("amountCents").asLong()).isEqualTo(12345);
        assertThat(result.get("text").asText()).contains(ENGLISH);

        long app = expenseWith(file);
        int version = version(app);
        assertThat(data(ocr(file, OWNER))).isEqualTo(result);
        assertThat(version(app)).isEqualTo(version);
        assertThat(status(app)).isEqualTo("DRAFT");
        assertThat(jdbc.queryForObject("SELECT invoice_no FROM expense_invoice WHERE attachment_id=?", String.class, file))
                .isEqualTo("MANUAL-01");
        assertThat(code(submit(app, OWNER))).isZero();
        assertThat(code(ocr(file, OWNER))).isEqualTo(40401);
        assertThat(code(ocr(file, "rd_head_li"))).isEqualTo(40401);
        verify(storage, times(2)).get(any());
    }

    @Test
    void rejectsBeforeStorageEvenForAnInvoiceRefBoundToTravel() throws Exception {
        long file = upload(textPdf(ENGLISH), "EXPENSE_INVOICE");
        assertThat(code(ocr(file, null))).isEqualTo(40101);
        assertThat(code(ocr(file, "admin"))).isEqualTo(40301);
        assertThat(code(ocr(file, OTHER))).isEqualTo(40401);
        assertThat(code(ocr(999999, OWNER))).isEqualTo(40401);
        var travel = travelBody(1000);
        travel.put("attachmentIds", List.of(file));
        draft("travel", OWNER, travel);
        assertThat(code(ocr(file, OWNER))).isEqualTo(40401);
        long wrongPurpose = upload(textPdf(ENGLISH), "CUSTOM_FIELD");
        assertThat(code(ocr(wrongPurpose, OWNER))).isEqualTo(40401);
        verify(storage, never()).get(any());
    }

    @Test
    void checksBothUploaderAndApplicantAndTheActualDraftInvoice() throws Exception {
        long file = upload(textPdf(ENGLISH), "EXPENSE_INVOICE");
        long app = expenseWith(file);
        jdbc.update("UPDATE application SET applicant_id=? WHERE id=?", uid(OTHER), app);
        assertThat(code(ocr(file, OWNER))).isEqualTo(40401);
        assertThat(code(ocr(file, OTHER))).isEqualTo(40401);
        jdbc.update("UPDATE application SET applicant_id=?,deleted_at=now() WHERE id=?", uid(OWNER), app);
        assertThat(code(ocr(file, OWNER))).isEqualTo(40401);
        jdbc.update("UPDATE application SET deleted_at=NULL WHERE id=?", app);
        jdbc.update("DELETE FROM expense_invoice WHERE attachment_id=?", file);
        assertThat(code(ocr(file, OWNER))).isEqualTo(40401);
        verify(storage, never()).get(any());
    }

    @Test
    void unknownFieldsAreExplicitNullAndDeletionDuringReadHidesResult() throws Exception {
        byte[] pdf = textPdf("No reliable invoice details");
        long file = upload(pdf, "EXPENSE_INVOICE");
        var result = data(ocr(file, OWNER));
        for (String field : List.of("invoiceNo", "occurDate", "amountCents")) {
            assertThat(result.get(field).isNull()).isTrue();
        }
        doAnswer(invocation -> {
            jdbc.update("UPDATE attachment SET status='DELETED', deleted_at=now() WHERE id=?", file);
            return new ByteArrayInputStream(pdf);
        }).when(storage).get(any());
        assertThat(code(ocr(file, OWNER))).isEqualTo(40401);
        assertThat(code(ocr(file, OWNER))).isEqualTo(40401);
        verify(storage, times(2)).get(any());
    }

    @Test
    void busyRequestsDoNotQueueOrReadMoreFiles() throws Exception {
        byte[] pdf = textPdf(ENGLISH);
        long file = upload(pdf, "EXPENSE_INVOICE");
        var active = new CountDownLatch(2);
        var release = new CountDownLatch(1);
        doAnswer(invocation -> {
            active.countDown();
            release.await(10, TimeUnit.SECONDS);
            return new ByteArrayInputStream(pdf);
        }).when(storage).get(any());
        var pool = Executors.newFixedThreadPool(2);
        try {
            var first = pool.submit(() -> ocr(file, OWNER));
            var second = pool.submit(() -> ocr(file, OWNER));
            assertThat(active.await(5, TimeUnit.SECONDS)).isTrue();
            assertThat(code(ocr(file, OWNER))).isEqualTo(42901);
            verify(storage, times(2)).get(any());
            release.countDown();
            assertThat(code(first.get(5, TimeUnit.SECONDS))).isZero();
            assertThat(code(second.get(5, TimeUnit.SECONDS))).isZero();
            assertThat(code(ocr(file, OWNER))).isZero();
        } finally {
            release.countDown();
            pool.shutdownNow();
        }
    }

    @Test
    void masksStorageErrorsAndRateLimitsByUser() throws Exception {
        long file = upload(textPdf(ENGLISH), "EXPENSE_INVOICE");
        doThrow(new StorageService.StorageException("secret-key", null)).when(storage).get(any());
        var failure = ocr(file, OWNER);
        assertThat(code(failure)).isEqualTo(50000);
        assertThat(body(failure).get("message").asText()).contains("读取票据失败").doesNotContain("secret-key");
        for (int i = 1; i < 10; i++) limits.check("invoice-ocr:" + uid(OWNER), 10);
        assertThat(code(ocr(file, OWNER))).isEqualTo(42901);
        assertThat(code(ocr(file, OTHER))).isEqualTo(40401);
        verify(storage).get(any());
    }

    private long upload(byte[] pdf, String refType) throws Exception {
        when(storage.put(any(), any(), anyLong(), any())).thenReturn("b".repeat(64));
        when(storage.get(any())).thenAnswer(invocation -> new ByteArrayInputStream(pdf));
        var file = new MockMultipartFile("file", "invoice.pdf", "application/pdf", pdf);
        return data(call(multipart("/files").file(file).param("refType", refType), OWNER, null)).get("id").asLong();
    }

    private long expenseWith(long file) throws Exception {
        var item = expenseItem(2000);
        item.put("noInvoice", false);
        item.remove("noInvoiceReason");
        item.put("invoices", List.of(map("attachmentId", file, "invoiceNo", "MANUAL-01")));
        return draft("expense", OWNER, expenseBody(List.of(item)));
    }

    private MvcResult ocr(long id, String user) throws Exception {
        return call(post("/files/{id}/invoice-ocr", id), user, null);
    }
}
