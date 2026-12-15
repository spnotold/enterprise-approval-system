package edu.zju.eas.flow;

import com.fasterxml.jackson.databind.JsonNode;
import edu.zju.eas.IntegrationTestBase;
import edu.zju.eas.common.Jsons;
import edu.zju.eas.dto.flow.DelegationDtos.Status;
import edu.zju.eas.repository.DelegationMapper;
import edu.zju.eas.repository.FlowQueryMapper;
import edu.zju.eas.service.flow.DelegationService;
import edu.zju.eas.service.flow.UserDirectory;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MvcResult;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

class DelegationIntegrationTest extends IntegrationTestBase {
    private static final String BASE = "/me/delegations";
    private static final String LI = "rd_head_li", WANG = "rd_emp_wang", CHEN = "rd_emp_chen";
    private static final String REASON = "私人行程不便审批";
    private final LocalDate today = LocalDate.now(CN);

    private Map<String, Object> request(String to, int start, int end) {
        return map("delegateId", uid(to), "startDate", today.plusDays(start), "endDate", today.plusDays(end),
                "reason", "　" + REASON + "  ");
    }

    private MvcResult create(String from, String to, int start, int end) throws Exception {
        return call(post(BASE), from, request(to, start, end));
    }

    private JsonNode list(String user) throws Exception {
        return data(call(get(BASE), user, null));
    }

    private long delegate(String from, String to) throws Exception {
        data(create(from, to, 0, 0));
        return list(from).get(0).path("id").asLong();
    }

    private MvcResult revoke(String user, long id) throws Exception {
        return call(post(BASE + "/" + id + "/revoke"), user, null);
    }

    @Test
    void endpointsRequireTaskAuthorityAndCandidatesUseCurrentDepartmentAndEligibility() throws Exception {
        assertThat(code(call(get(BASE), null, null))).isEqualTo(40101);
        jdbc.update("UPDATE sys_user SET dept_id = 1 WHERE username IN ('admin', 'mkt_emp_zhou')");
        jdbc.update("UPDATE sys_user SET status = 'DISABLED' WHERE username = 'mkt_emp_zhou'");
        jdbc.update("INSERT INTO user_role(user_id,role_id) SELECT ?,id FROM role WHERE code='EMPLOYEE'", uid("admin"));
        jdbc.update("DELETE FROM user_role WHERE user_id=?", uid(CHEN));
        authInfo.evictAll();
        for (String user : List.of("admin", CHEN)) {
            assertThat(code(call(get(BASE + "/candidates"), user, null))).isEqualTo(40301);
            assertThat(code(call(get(BASE), user, null))).isEqualTo(40301);
            assertThat(code(create(user, WANG, 0, 0))).isEqualTo(40301);
            assertThat(code(revoke(user, 1))).isEqualTo(40301);
        }
        JsonNode candidates = data(call(get(BASE + "/candidates"), LI, null));
        assertThat(candidates).hasSize(1);
        assertThat(candidates.get(0).size()).isEqualTo(3);
        assertThat(candidates.get(0).path("id").asLong()).isEqualTo(uid(WANG));
        assertThat(candidates.get(0).path("realName").asText()).isEqualTo("王工");
        assertThat(candidates.get(0).path("deptName").asText()).isEqualTo("研发部");
        for (String user : List.of(LI, "admin", CHEN, "mkt_emp_zhou", "fin_head_qian")) {
            assertThat(code(create(LI, user, 0, 0))).as(user).isEqualTo(42201);
        }
        assertThat(list(LI)).isEmpty();
    }

    @Test
    void datesAreStrictInclusiveAndReasonIsCountedAfterTrimming() throws Exception {
        for (var invalid : List.of(request(CHEN, -1, 0), request(CHEN, 3, 2), request(CHEN, 0, 90))) {
            assertThat(code(call(post(BASE), LI, invalid))).isEqualTo(42201);
        }
        for (String invalid : List.of("2099-02-29", today + "T00:00:00", "2099-2-01")) {
            var body = request(CHEN, 0, 0);
            body.put("startDate", invalid);
            assertThat(code(call(post(BASE), LI, body))).isEqualTo(42201);
        }
        for (String invalid : List.of("　短短短　", "\u00a0短短短\u00a0", "📅".repeat(4), "长".repeat(201))) {
            var body = request(CHEN, 0, 0);
            body.put("reason", invalid);
            assertThat(code(call(post(BASE), LI, body))).isEqualTo(42201);
        }
        var max = request(CHEN, 0, 89);
        max.put("reason", "  " + "📅".repeat(200) + "  ");
        data(call(post(BASE), LI, max));
        assertThat(list(LI).get(0).path("reason").asText()).isEqualTo("📅".repeat(200));
        assertThat(code(create(LI, WANG, 89, 90))).isEqualTo(42201); // 首尾相接同样重叠
        data(create(LI, WANG, 90, 90));
        assertThat(list(LI).findValuesAsText("status")).containsExactly("SCHEDULED", "ACTIVE");
        long scheduled = list(LI).get(0).path("id").asLong();
        data(revoke(LI, scheduled));
        assertThat(list(WANG).get(0).path("status").asText()).isEqualTo("REVOKED");
    }

    @Test
    void historyIsPrivateOnlySenderCanRevokeAndBothWritesAreAuditedOnce() throws Exception {
        long id = delegate(LI, CHEN);
        JsonNode sent = list(LI);
        assertThat(list(CHEN)).isEqualTo(sent);
        assertThat(list(WANG)).isEmpty();
        JsonNode entry = sent.get(0);
        assertThat(entry.path("delegator").path("realName").asText()).isEqualTo("李研");
        assertThat(entry.path("delegate").path("realName").asText()).isEqualTo("陈工");
        assertThat(entry.path("reason").asText()).isEqualTo(REASON);
        assertThat(entry.path("startDate").asText()).isEqualTo(today.toString());
        assertThat(entry.path("endDate").asText()).isEqualTo(today.toString());
        assertThat(entry.path("status").asText()).isEqualTo("ACTIVE");
        assertThat(code(revoke(WANG, id))).isEqualTo(40401);
        assertThat(code(revoke(CHEN, id))).isEqualTo(40401);
        data(revoke(LI, id));
        assertThat(code(revoke(LI, id))).isEqualTo(40901);
        assertThat(list(CHEN).get(0).path("status").asText()).isEqualTo("REVOKED");
        assertThat(jdbc.queryForList("""
                SELECT action FROM audit_log WHERE target_type = 'APPROVAL_DELEGATION' AND target_id=?
                  AND operator_id=? AND reason IS NULL ORDER BY id
                """, String.class, Long.toString(id), uid(LI))).containsExactly("DELEGATION_CREATE", "DELEGATION_REVOKE");
        data(create(LI, WANG, 0, 0)); // 撤销后可重新委托
    }

    @Test
    void futureAndExpiredDelegationsAreListedButDoNotApply() throws Exception {
        long expired = jdbc.queryForObject("""
                INSERT INTO approval_delegation(delegator_id,delegate_id,start_date,end_date,reason)
                VALUES (?,?,?,?,?) RETURNING id
                """, Long.class, uid(LI), uid(CHEN), today.minusDays(2), today.minusDays(1), REASON);
        data(create(LI, CHEN, 1, 2));
        data(create(CHEN, WANG, 3, 4)); // 非重叠时间段可变更委托方向
        assertThat(list(CHEN).findValuesAsText("status")).containsExactly("SCHEDULED", "SCHEDULED", "EXPIRED");
        assertThat(code(revoke(LI, expired))).isEqualTo(40901);
        long app = submitted("travel", WANG, travelBody(100_000));
        assertThat(pendingTask(app, LI)).isNotNull();
        assertThat(pendingTask(app, CHEN)).isNull();
    }

    @Test
    void changesStatusAtShanghaiMidnightEvenWithUtcClock(@Autowired DelegationMapper mapper,
                                                        @Autowired FlowQueryMapper flow,
                                                        @Autowired UserDirectory users) throws Exception {
        delegate(LI, CHEN);
        Instant midnight = today.atStartOfDay(CN).toInstant();
        var boundaries = Map.of(midnight.minusSeconds(1), Status.SCHEDULED, midnight, Status.ACTIVE,
                midnight.plusSeconds(86_399), Status.ACTIVE, midnight.plusSeconds(86_400), Status.EXPIRED);
        boundaries.forEach((instant, expected) -> {
            var service = new DelegationService(mapper, flow, users, Clock.fixed(instant, ZoneOffset.UTC));
            assertThat(service.list(uid(LI)).get(0).status()).as(instant.toString()).isEqualTo(expected);
        });
    }

    @Test
    void noChainOrCycleEvenIfCreatedInReverseOrder() throws Exception {
        data(create(LI, WANG, 1, 3));
        assertThat(code(create(WANG, LI, 0, 1))).isEqualTo(42201);
        assertThat(code(create(WANG, CHEN, 2, 2))).isEqualTo(42201);
        assertThat(code(create(CHEN, LI, 3, 4))).isEqualTo(42201);
        data(create(CHEN, WANG, 0, 5));
    }

    @ParameterizedTest
    @CsvSource({"rd_head_li,rd_emp_chen", "rd_emp_wang,rd_head_li", "rd_emp_wang,rd_emp_chen"})
    void racingOverlapsCyclesAndChainsHaveOneWinner(String from, String to) throws Exception {
        var pool = Executors.newFixedThreadPool(2);
        var start = new CyclicBarrier(2);
        try {
            Callable<Integer> first = () -> { start.await(5, TimeUnit.SECONDS); return code(create(LI, WANG, 0, 1)); };
            Callable<Integer> second = () -> { start.await(5, TimeUnit.SECONDS); return code(create(from, to, 1, 2)); };
            var a = pool.submit(first);
            var b = pool.submit(second);
            assertThat(List.of(a.get(10, TimeUnit.SECONDS), b.get(10, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder(0, 42201);
            assertThat(jdbc.queryForObject("SELECT count(*) FROM approval_delegation", Integer.class)).isOne();
            assertThat(jdbc.queryForObject("SELECT count(*) FROM audit_log WHERE action='DELEGATION_CREATE'", Integer.class)).isOne();
        } finally {
            pool.shutdownNow();
        }
    }

    private JsonNode preview(long app, String user) throws Exception {
        return data(call(get("/applications/" + app + "/path-preview"), user, null)).path("nodes").get(0);
    }

    private JsonNode detail(long app, String user) throws Exception {
        return data(call(get("/applications/" + app), user, null));
    }

    private JsonNode snapshot(long app) {
        return Jsons.read(jdbc.queryForObject("SELECT snapshot::text FROM flow_instance WHERE application_id=?",
                String.class, app), JsonNode.class).path("nodes");
    }

    @Test
    void previewSnapshotTaskNotificationAndApprovalUseActualApproverWithoutLeakingReason() throws Exception {
        long old = submitted("travel", WANG, travelBody(100_000));
        long app = draft("travel", WANG, travelBody(100_000));
        assertThat(preview(app, WANG).path("assignee").path("id").asLong()).isEqualTo(uid(LI));
        long id = delegate(LI, CHEN);
        JsonNode node = preview(app, WANG);
        assertThat(node.path("assignee").path("id").asLong()).isEqualTo(uid(CHEN));
        String note = node.path("resolveNote").asText();
        assertThat(note).contains("个人委托 #" + id, "李研", "陈工").doesNotContain(REASON);
        assertThat(data(submit(app, WANG)).path("currentNode").toString()).contains("陈工");
        assertThat(snapshot(app).get(0).path("resolveNote").asText()).isEqualTo(note);
        assertThat(snapshot(app).get(0).path("assignee").path("id").asLong()).isEqualTo(uid(CHEN));
        assertThat(snapshot(app).toString()).doesNotContain(REASON);
        assertThat(pendingTask(old, LI)).isNotNull();
        assertThat(pendingTask(app, LI)).isNull();
        Long task = pendingTask(app, CHEN);
        assertThat(task).isNotNull();
        assertThat(data(call(get("/tasks/pending"), CHEN, null)).path("records").get(0).path("taskId").asLong()).isEqualTo(task);
        assertThat(jdbc.queryForList("SELECT recipient_id FROM notification WHERE application_id=? AND type='TASK_ASSIGNED'",
                Long.class, app)).containsExactly(uid(CHEN));
        JsonNode detail = detail(app, CHEN);
        assertThat(detail.path("myTaskId").asLong()).isEqualTo(task);
        assertThat(detail.path("allowedActions").toString()).contains("APPROVE", "REJECT");
        assertThat(detail.at("/flow/nodes/0/resolveNote").asText()).isEqualTo(note);
        assertThat(detail(app, LI).path("allowedActions").toString()).doesNotContain("APPROVE", "REJECT");
        for (String action : List.of("approve", "reject")) {
            assertThat(code(action("/tasks/" + task + "/" + action, LI,
                    map("appVersion", version(app), "comment", "原审批人尝试办理"), key()))).isEqualTo(40302);
        }
        data(approve(app, CHEN));
        assertThat(status(app)).isEqualTo("APPROVED");
        assertThat(detail(app, WANG).at("/logs/1/operatorName").asText()).isEqualTo("陈工");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM assignee_history", Integer.class)).isZero();
    }

    @Test
    void selfApprovalFallbackRunsBeforeDelegation() throws Exception {
        jdbc.update("UPDATE sys_user SET dept_id=(SELECT dept_id FROM sys_user WHERE username='ceo_zhao') WHERE username='mkt_emp_zhou'");
        delegate(LI, CHEN);
        delegate("ceo_zhao", "mkt_emp_zhou");
        long app = submitted("travel", LI, travelBody(100_000));
        assertThat(pendingTask(app, CHEN)).isNull();
        assertThat(pendingTask(app, "mkt_emp_zhou")).isNotNull();
        assertThat(snapshot(app).get(0).path("resolveNote").asText()).contains("替代", "赵总", "委托", "周敏");
    }

    @Test
    void waitingRoleNodeIsFrozenAtSubmissionNotAtActivation() throws Exception {
        String wu = "fin_auditor_wu", qian = "fin_head_qian";
        long before = submitted("expense", WANG, expenseBody(List.of(expenseItem(100_000))));
        long id = delegate(wu, qian);
        data(approve(before, LI));
        assertThat(pendingTask(before, wu)).isNotNull();
        long during = submitted("expense", WANG, expenseBody(List.of(expenseItem(100_000))));
        JsonNode frozen = snapshot(during);
        assertThat(frozen.get(1).path("resolveNote").asText()).contains("吴审", "钱会计", "委托");
        data(revoke(wu, id));
        data(approve(during, LI));
        assertThat(snapshot(during)).isEqualTo(frozen);
        assertThat(pendingTask(during, wu)).isNull();
        assertThat(pendingTask(during, qian)).isNotNull();
        data(approve(during, qian));
        assertThat(status(during)).isEqualTo("APPROVED");
        long after = submitted("expense", WANG, expenseBody(List.of(expenseItem(100_000))));
        assertThat(snapshot(after).get(1).path("assignee").path("id").asLong()).isEqualTo(uid(wu));
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "UPDATE sys_user SET status='DISABLED' WHERE id=?",
            "UPDATE sys_user SET dept_id=2 WHERE id=?",
            "DELETE FROM user_role WHERE user_id=?",
            "INSERT INTO user_role(user_id,role_id) SELECT ?,id FROM role WHERE code='SYS_ADMIN'"
    })
    void lostEligibilityAfterPreviewFallsBackToOriginal(String change) throws Exception {
        delegate(LI, CHEN);
        long app = draft("travel", WANG, travelBody(100_000));
        assertThat(preview(app, WANG).path("assignee").path("id").asLong()).isEqualTo(uid(CHEN));
        jdbc.update(change, uid(CHEN));
        data(submit(app, WANG));
        assertThat(pendingTask(app, LI)).isNotNull();
        assertThat(pendingTask(app, CHEN)).isNull();
        assertThat(snapshot(app).get(0).path("resolveNote").asText()).doesNotContain("委托");
    }

    @Test
    void applicantCannotBecomeOwnApproverAndAdminTransferDoesNotFollowPersonalDelegation() throws Exception {
        delegate(LI, CHEN);
        long self = submitted("travel", CHEN, travelBody(100_000));
        assertThat(pendingTask(self, CHEN)).isNull();
        assertThat(pendingTask(self, LI)).isNotNull();
        long app = submitted("travel", WANG, travelBody(100_000));
        Long task = pendingTask(app, CHEN);
        assertThat(code(transfer(task, WANG))).isEqualTo(42201);
        data(transfer(task, LI)); // 明确转回李研，不应再次被他的个人委托重定向
        assertThat(pendingTask(app, CHEN)).isNull();
        assertThat(pendingTask(app, LI)).isNotNull();
        assertThat(snapshot(app).get(0).path("assignee").path("id").asLong()).isEqualTo(uid(CHEN));
        assertThat(jdbc.queryForObject("SELECT from_user_id FROM assignee_history WHERE from_task_id=?",
                Long.class, task)).isEqualTo(uid(CHEN));
        data(approve(app, LI));
    }

    private MvcResult transfer(Long task, String to) throws Exception {
        return call(post("/admin/tasks/" + task + "/transfer"), "admin", map("toUserId", uid(to), "reason", "人工调整审批人"));
    }

    @ParameterizedTest
    @ValueSource(strings = {"COUNTERSIGN", "OR_SIGN"})
    void delegateAlreadyInOriginalCandidateListDoesNotDisplaceAVote(String mode) throws Exception {
        delegate(LI, CHEN);
        long app = multi(mode, LI, CHEN);
        assertThat(pendingTask(app, LI)).isNotNull();
        assertThat(pendingTask(app, CHEN)).isNotNull();
        assertThat(snapshot(app).get(0).path("candidates")).hasSize(2);
        assertThat(snapshot(app).get(0).path("requiredCount").asInt()).isEqualTo(mode.equals("COUNTERSIGN") ? 2 : 1);
        data(approve(app, LI));
        assertThat(pendingTask(app, CHEN) != null).isEqualTo(mode.equals("COUNTERSIGN"));
    }

    @Test
    void convergingDelegationsKeepTwoDistinctVotesAndCannotBeMergedByTransfer() throws Exception {
        delegate(LI, CHEN);
        delegate(WANG, CHEN);
        long app = multi("COUNTERSIGN", LI, WANG);
        assertThat(pendingTask(app, LI)).isNull();
        assertThat(pendingTask(app, CHEN)).isNotNull();
        Long second = pendingTask(app, WANG);
        assertThat(second).isNotNull();
        assertThat(code(transfer(second, CHEN))).isEqualTo(42201);
        data(approve(app, CHEN));
        assertThat(code(transfer(second, CHEN))).isEqualTo(42201);
        assertThat(detail(app, WANG).at("/flow/nodes/0/approvedCount").asInt()).isOne();
        data(approve(app, WANG));
        assertThat(pendingTask(app, "ceo_zhao")).isNotNull();
    }

    @Test
    void multipleDelegationsPreserveLongNotesAndOrSignCancelsActualPeer() throws Exception {
        jdbc.update("UPDATE sys_user SET real_name=repeat('甲',50) WHERE username IN ('rd_head_li','fin_auditor_wu')");
        jdbc.update("UPDATE sys_user SET real_name=repeat('乙',50) WHERE username IN ('rd_emp_chen','fin_head_qian')");
        long one = delegate(LI, CHEN);
        long two = delegate("fin_auditor_wu", "fin_head_qian");
        long app = multi("OR_SIGN", LI, "fin_auditor_wu");
        String note = snapshot(app).get(0).path("resolveNote").asText();
        assertThat(note).hasSizeGreaterThan(200).contains("#" + one, "#" + two).doesNotContain(REASON);
        assertThat(detail(app, CHEN).at("/flow/nodes/0/resolveNote").asText()).isEqualTo(note);
        Long peer = pendingTask(app, "fin_head_qian");
        data(approve(app, CHEN));
        assertThat(jdbc.queryForObject("SELECT status FROM approval_task WHERE id=?", String.class, peer)).isEqualTo("CANCELED");
        assertThat(pendingTask(app, "ceo_zhao")).isNotNull();
    }

    private long multi(String mode, String first, String second) throws Exception {
        long template = jdbc.queryForObject("""
                INSERT INTO process_template(code,name,category,biz_type,enabled)
                VALUES ('MULTI','多人委托','CUSTOM','CUSTOM',true) RETURNING id
                """, Long.class);
        var nodes = List.of(map("nodeKey", "N1", "name", "多人审批", "mode", mode, "approverRule",
                        map("type", "SPECIFIED_USER", "userIds", List.of(uid(first), uid(second)))),
                map("nodeKey", "N2", "name", "终审", "approverRule", map("type", "SPECIFIED_USER", "userId", uid("ceo_zhao"))));
        long version = jdbc.queryForObject("""
                INSERT INTO process_template_version(template_id,version_no,status,form_schema,node_config,published_at)
                VALUES (?,1,'PUBLISHED','{"fields":[{"key":"note","label":"说明","type":"TEXT"}]}',?::jsonb,now()) RETURNING id
                """, Long.class, template, Jsons.write(map("nodes", nodes)));
        jdbc.update("UPDATE process_template SET current_version_id=? WHERE id=?", version, template);
        return submitted("custom", "mkt_emp_zhou", map("templateId", template, "templateVersionId", version,
                "title", "多人委托测试", "formValues", map("note", "审批")));
    }
}
