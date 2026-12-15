package edu.zju.eas.flow;

import edu.zju.eas.IntegrationTestBase;
import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;

class DelegatedCountersignTest extends IntegrationTestBase {
    @Test
    void threeDelegationsKeepAllSignaturesAndTheFullResolutionNote() throws Exception {
        var approvers = List.of("rd_head_li", "mkt_head_sun", "fin_auditor_wu");
        var delegates = List.of("rd_emp_chen", "mkt_emp_zhou", "fin_head_qian");
        // 六个合法长姓名足以超过旧 resolve_note 的 200 字上限。
        jdbc.update("UPDATE sys_user SET real_name = real_name || repeat('甲', 35)");
        String today = LocalDate.now(CN).toString();
        for (int i = 0; i < approvers.size(); i++) {
            data(call(post("/me/delegations"), approvers.get(i), map("delegateId", uid(delegates.get(i)),
                    "startDate", today, "endDate", today, "reason", "出差期间请代为处理")));
        }

        // 通过模板发布接口生成会签节点，不直接改写已发布的版本。
        String url = "/admin/templates/4";
        data(call(post(url + "/draft"), "admin", null));
        var field = map("key", "reason", "type", "TEXT", "label", "事由", "required", true);
        var rule = map("type", "SPECIFIED_USER", "userIds", approvers.stream().map(this::uid).toList());
        var node = map("nodeKey", "N1", "name", "联合审批", "mode", "COUNTERSIGN", "approverRule", rule);
        var last = map("nodeKey", "N2", "name", "最终审批", "mode", "SINGLE",
                "approverRule", map("type", "SPECIFIED_USER", "userId", uid("ceo_zhao")));
        data(call(put(url + "/draft"), "admin", map("formSchema", map("fields", List.of(field)),
                "nodeConfig", map("nodes", List.of(node, last)))));
        var version = data(call(post(url + "/publish"), "admin", map("changeNote", "切换为三人会签")));
        long id = submitted("custom", "rd_emp_wang", map("templateId", 4, "templateVersionId",
                version.at("/published/id").asLong(), "title", "多人审批", "formValues", map("reason", "联合审批测试")));

        var first = data(call(get("/applications/" + id), "rd_emp_wang", null)).at("/flow/nodes/0");
        assertThat(first.path("requiredCount").asInt()).isEqualTo(3);
        assertThat(first.path("resolveNote").asText()).contains("李研", "陈工", "孙经理", "周敏", "吴审", "钱会计")
                .doesNotContain("出差期间请代为处理");
        for (String from : approvers) assertThat(pendingTask(id, from)).isNull();
        for (String to : delegates) {
            assertThat(pendingTask(id, "ceo_zhao")).isNull();
            assertThat(pendingTask(id, to)).isNotNull();
            data(approve(id, to));
        }
        assertThat(pendingTask(id, "ceo_zhao")).isNotNull();
        data(approve(id, "ceo_zhao"));
        assertThat(status(id)).isEqualTo("APPROVED");
    }
}
