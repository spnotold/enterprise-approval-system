package edu.zju.eas.repository;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import edu.zju.eas.model.common.Attachment;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

@Mapper  // 由 @MapperScan 统一扫描
public interface AttachmentMapper extends BaseMapper<Attachment> {
    /** 识别权比附件查看权窄；不能只信上传时指定的 ref_type，绑定后还要核对实际票据和草稿。 */
    @Select("""
            SELECT f.storage_key, f.content_type, f.size_bytes FROM attachment f
             WHERE f.id = #{id} AND f.uploader_id = #{uid} AND f.deleted_at IS NULL
               AND f.ref_type = 'EXPENSE_INVOICE'
               AND ((f.status = 'TEMP' AND f.application_id IS NULL)
                 OR (f.status = 'BOUND' AND EXISTS (
                        SELECT 1 FROM application a JOIN expense_invoice i ON i.application_id = a.id
                         WHERE a.id = f.application_id AND i.attachment_id = f.id
                           AND a.applicant_id = #{uid} AND a.type = 'EXPENSE' AND a.status = 'DRAFT'
                           AND a.deleted_at IS NULL AND a.submitted_at IS NULL)))
            """)
    Attachment editableInvoice(@Param("id") Long id, @Param("uid") Long uid);
}
