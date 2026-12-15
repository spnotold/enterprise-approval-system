package edu.zju.eas.repository;

import edu.zju.eas.dto.common.UserBrief;
import org.apache.ibatis.annotations.MapKey;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Options;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;

@Mapper
public interface DelegationMapper {
    record Entry(Long id, Long delegatorId, Long delegateId, LocalDate startDate, LocalDate endDate,
                 String reason, boolean revoked) {
    }

    @Select("""
            SELECT id, delegator_id, delegate_id, start_date, end_date, reason, revoked_at IS NOT NULL AS revoked
              FROM approval_delegation
             WHERE delegator_id = #{uid} OR delegate_id = #{uid}
             ORDER BY id DESC
            """)
    List<Entry> list(@Param("uid") Long uid);

    /** 创建时按同一条件重新校验指定的受托人，不信任客户端传来的候选人。 */
    @Select("""
            SELECT u.id, u.real_name, d.name AS dept_name
              FROM sys_user me JOIN department d ON d.id = me.dept_id AND d.deleted_at IS NULL
              JOIN eligible_approver u ON u.dept_id = d.id AND u.id <> me.id
             WHERE me.id = #{uid} AND (#{target}::bigint IS NULL OR u.id = #{target})
             ORDER BY u.id
            """)
    List<UserBrief> candidates(@Param("uid") Long uid, @Param("target") Long target);

    /** 先按相同顺序锁定双方，下一条语句才能看到等待期间提交的重叠委托（包括反向委托）。 */
    @Select("SELECT id FROM sys_user WHERE id IN (#{uid}, #{target}) ORDER BY id FOR NO KEY UPDATE")
    List<Long> lockParticipants(@Param("uid") Long uid, @Param("target") Long target);

    /** 同期不能重复外发、收到后再转出，或把委托交给已有外发的人；允许多人委托给同一人。 */
    @Select("""
            SELECT delegator_id FROM approval_delegation
             WHERE revoked_at IS NULL AND start_date <= #{end} AND end_date >= #{start}
               AND (delegator_id IN (#{uid}, #{target}) OR delegate_id = #{uid})
            """)
    List<Long> conflictingDelegators(@Param("uid") Long uid, @Param("target") Long target,
                                     @Param("start") LocalDate start, @Param("end") LocalDate end);

    @Select(value = """
            INSERT INTO approval_delegation (delegator_id, delegate_id, start_date, end_date, reason)
            VALUES (#{uid}, #{target}, #{start}, #{end}, #{reason}) RETURNING id
            """, affectData = true)
    @Options(flushCache = Options.FlushCachePolicy.TRUE, useCache = false)
    Long insert(@Param("uid") Long uid, @Param("target") Long target, @Param("start") LocalDate start,
                @Param("end") LocalDate end, @Param("reason") String reason);

    @Select("SELECT delegate_id FROM approval_delegation WHERE id = #{id} AND delegator_id = #{uid}")
    Long ownedTarget(@Param("id") Long id, @Param("uid") Long uid);

    @Update("""
            UPDATE approval_delegation SET revoked_at = now()
             WHERE id = #{id} AND delegator_id = #{uid} AND revoked_at IS NULL AND end_date >= #{today}
            """)
    int revoke(@Param("id") Long id, @Param("uid") Long uid, @Param("today") LocalDate today);

    /** 流程只读委托来源和双方身份，不读取委托原因。 */
    record Active(Long id, Long delegatorId, String delegatorName, Long delegateId, String delegateName) {
    }

    @Select("""
            <script>
            SELECT a.id, a.delegator_id, src.real_name AS delegator_name, a.delegate_id, dst.real_name AS delegate_name
              FROM approval_delegation a
              JOIN eligible_approver src ON src.id = a.delegator_id
              JOIN eligible_approver dst ON dst.id = a.delegate_id AND dst.dept_id = src.dept_id
              JOIN department d ON d.id = src.dept_id AND d.deleted_at IS NULL
             WHERE a.revoked_at IS NULL AND #{today} BETWEEN a.start_date AND a.end_date
               AND a.delegator_id IN
               <foreach collection="ids" item="id" open="(" separator="," close=")">#{id}</foreach>
            </script>
            """)
    @MapKey("delegatorId")
    Map<Long, Active> activeFor(@Param("ids") List<Long> ids, @Param("today") LocalDate today);
}
