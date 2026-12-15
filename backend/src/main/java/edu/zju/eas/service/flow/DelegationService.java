package edu.zju.eas.service.flow;

import edu.zju.eas.common.AuditTrail;
import edu.zju.eas.common.Audited;
import edu.zju.eas.common.Times;
import edu.zju.eas.dto.common.UserBrief;
import edu.zju.eas.dto.flow.DelegationDtos.Create;
import edu.zju.eas.dto.flow.DelegationDtos.Status;
import edu.zju.eas.dto.flow.DelegationDtos.View;
import edu.zju.eas.repository.DelegationMapper;
import edu.zju.eas.repository.DelegationMapper.Entry;
import edu.zju.eas.repository.FlowQueryMapper;
import edu.zju.eas.response.BizException;
import edu.zju.eas.response.ErrorCode;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

@Service
@RequiredArgsConstructor
public class DelegationService {
    private final DelegationMapper mapper;
    private final FlowQueryMapper flow;
    private final UserDirectory users;
    private final Clock clock;

    public List<UserBrief> candidates(Long uid) {
        requireEligible(uid);
        return mapper.candidates(uid, null);
    }

    public List<View> list(Long uid) {
        requireEligible(uid);
        List<Entry> entries = mapper.list(uid);
        Map<Long, UserBrief> people = users.briefs(entries.stream()
                .flatMap(e -> Stream.of(e.delegatorId(), e.delegateId())).toList());
        LocalDate today = today();
        return entries.stream().map(e -> new View(e.id(), people.get(e.delegatorId()), people.get(e.delegateId()),
                e.startDate(), e.endDate(), e.reason(), status(e, today))).toList();
    }

    @Transactional
    @Audited(action = "DELEGATION_CREATE", targetType = "APPROVAL_DELEGATION")
    public void create(Long uid, Create request) {
        Long target = request.delegateId();
        if (uid.equals(target)) {
            throw BizException.rule("delegateId", "DELEGATION_SELF", "不能委托给自己");
        }
        LocalDate start = date(request.startDate(), "startDate");
        LocalDate end = date(request.endDate(), "endDate");
        if (start.isBefore(today())) {
            throw BizException.rule("startDate", "DELEGATION_PAST", "开始日期不能早于今天");
        }
        if (end.isBefore(start) || end.isAfter(start.plusDays(89))) {
            throw BizException.rule("endDate", "DELEGATION_PERIOD", "结束日期不能早于开始日期，含首尾最长 90 天");
        }
        String reason = checkedReason(request.reason());

        mapper.lockParticipants(uid, target);
        requireEligible(uid);
        if (mapper.candidates(uid, target).isEmpty()) {
            throw BizException.rule("delegateId", "DELEGATION_TARGET", "请选择本部门有审批资格的同事");
        }
        List<Long> conflicts = mapper.conflictingDelegators(uid, target, start, end);
        if (conflicts.contains(uid)) {
            throw BizException.rule("startDate", "DELEGATION_OVERLAP", "该时段已有发出的委托");
        }
        if (!conflicts.isEmpty()) {
            throw BizException.rule("delegateId", "DELEGATION_CHAIN", "同一时段不能转委托或循环委托");
        }
        Long id = mapper.insert(uid, target, start, end, reason);
        AuditTrail.record(id, null, Map.of("delegatorId", uid, "delegateId", target,
                "startDate", start, "endDate", end), null);
    }

    @Transactional
    @Audited(action = "DELEGATION_REVOKE", targetType = "APPROVAL_DELEGATION")
    public void revoke(Long uid, Long id) {
        requireEligible(uid);
        Long target = mapper.ownedTarget(id, uid);
        if (target == null) {
            throw BizException.notFound();
        }
        if (mapper.revoke(id, uid, today()) == 0) {
            throw new BizException(ErrorCode.STATE_CHANGED, "委托已过期或已撤销");
        }
        AuditTrail.record(id, Map.of("delegatorId", uid, "delegateId", target), Map.of("status", Status.REVOKED), null);
    }

    Map<Long, DelegationMapper.Active> activeFor(List<Long> approvers) {
        return approvers.isEmpty() ? Map.of() : mapper.activeFor(approvers, today());
    }

    private void requireEligible(Long uid) {
        if (!flow.eligibleApprover(uid)) {
            throw BizException.forbidden();
        }
    }

    private LocalDate today() {
        return LocalDate.now(clock.withZone(Times.ZONE));
    }

    private static String checkedReason(String value) {
        int start = 0, end = value.length();
        while (start < end && whitespace(value.charAt(start))) start++;
        while (end > start && whitespace(value.charAt(end - 1))) end--;
        String reason = value.substring(start, end);
        int length = reason.codePointCount(0, reason.length());
        if (length < 5 || length > 200 || reason.indexOf('\0') >= 0) {
            throw BizException.rule("reason", "REASON_INVALID", "委托原因需填写 5–200 字");
        }
        return reason;
    }

    // String.strip() 会保留不换行空格，需与前端 trim 的口径对齐。
    private static boolean whitespace(char c) {
        return Character.isWhitespace(c) || Character.isSpaceChar(c) || c == '\uFEFF';
    }

    private static LocalDate date(String value, String field) {
        try {
            if (value.length() == 10) {
                return LocalDate.parse(value);
            }
        } catch (DateTimeParseException ignored) {
            // 日期格式不符或日期本身不存在。
        }
        throw BizException.rule(field, "DELEGATION_DATE", "请填写有效日期，格式为 YYYY-MM-DD");
    }

    private static Status status(Entry e, LocalDate today) {
        if (e.revoked()) return Status.REVOKED;
        if (today.isBefore(e.startDate())) return Status.SCHEDULED;
        if (today.isAfter(e.endDate())) return Status.EXPIRED;
        return Status.ACTIVE;
    }
}
