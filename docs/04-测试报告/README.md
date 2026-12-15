# 测试报告

2026 年 12 月 15 日，提交版 554 项自动化测试全部通过，失败、错误、跳过均为 0。下表只计算测试程序实际执行的用例。容器重建、手机操作和邮件收取单独记录。

| 模块 | 通过数 | 运行环境 | 核对内容 |
|---|---:|---|---|
| 后端 | 161 / 161 | JDK 17、JUnit 5、PostgreSQL 16 | 26 份 Surefire 报告，包含真实票据识别测试 |
| 电脑端 | 269 / 269 | Node.js 24、Vitest | 19 个测试文件，覆盖表单、工作台、权限和模板编辑 |
| 移动端 | 124 / 124 | Node.js 24、Node test runner | 16 个测试文件，覆盖表单、消息、手势和日期查询 |

电脑端的 ESLint、两端类型检查、共享文件检查，以及 Web、H5、微信小程序构建均通过。Vite 提示部分文件较大。小程序构建后，静态图片引用检查通过。各组测试计数见提交包本目录下的 `测试结果.txt`。

## 1. 在运行中的系统里检查了什么

| 记录 | 操作和结果 |
|---|---|
| [部署测试](部署测试.md) | 新建采购、报销、差旅和设备借用单。保留数据卷，重建全部容器。4 张申请、12 条审批日志和 5 份附件与重建前一致。 |
| [票据与委托测试](票据与委托测试.md) | 同一张样票用四种文件格式读取，均为 128.60 元。李研撤销委托后，陈工仍能批原单，新提交的单交给李研。 |
| [移动端测试](移动端测试.md) | 手机网页试用四类申请。iPhone 微信验证滑动审批，Android 15 模拟器验证消息跳转。用章驳回邮件在 4 秒后到达演示邮箱。 |

后端集成测试连接真实 PostgreSQL，用模拟服务代替 MinIO。文件上传、下载和重建后内容比对在容器中另做。iPhone 审批用真机页面事件测试，主视频中对应片段是只读回放。演示邮箱没有向外部邮箱投递。

## 2. 关键用例

下表对应[设计文档](../02-设计文档/README.md)的 Q17。在[后端测试目录](../../backend/src/test/java/edu/zju/eas)搜索方法名即可找到用例。表内的 403、404、409 和 422 是这些操作预期收到的响应。

| 编号 | 场景 | 测试方法 | 结果 |
|---|---|---|---|
| T01 | `rd_emp_chen` 打开 `rd_emp_wang` 的申请详情、日志；`scope=mine` 列表 | `t01_colleagueCannotSeeOthersApplication` | 详情、日志 404，列表不含王工的单 |
| T02 | `mkt_head_sun` 查本部门申请、打开研发部申请 | `t02_deptHeadOnlySeesOwnDepartment` | 列表只有市场部，研发部单 404 |
| T03 | `fin_auditor_wu` 批准仍在部门负责人节点的单 | `t03_onlyCurrentApproverCanAct` | 403 / `40302`，状态不变 |
| T04 | `admin` 调用批准接口、访问待办 | `t04_adminCannotApprove` | 403 / `40301`；待办 403；业务详情 404 |
| T05 | `rd_head_li` 提交报销 | `t05_deptHeadOwnApplicationGoesToFallback` | 第 1 节点替代为 `ceo_zhao`，节点记录替代说明；李研待办为空 |
| T06 | 保存与提交时请求体带 `applicantId`、`totalAmountCents`、`status` | `t06_clientCannotOverrideApplicantOrTotals` | 申请人仍为王工，金额按明细重算 |
| T07 | 两条明细 0.10 元、0.20 元 | `t07_totalIsRecomputedInCents` | 合计 30 分 |
| T08 | 两条明细挂同一个票据文件 | `t08_sameInvoiceFileTwiceInOneReport` | 422，`EXP_DUP_INVOICE_IN_APP` |
| T09 | `.exe` 改名为 `.png` 上传 | `t09_renamedExecutableIsRejected` | 415 / `41501` |
| T10 | 撤回与批准同时发出（`CountDownLatch` 对齐，连续 20 轮） | `t10_withdrawAndApproveRace` | 每轮恰好一个 200、一个 409；只有一条有效日志；无残留待办 |
| T11 | 同一待办用两个幂等键并发批准 | `t11_concurrentApproveSameTask` | 一个成功，另一个 409；下一节点只有一个待办 |
| T12 | 同一 `Idempotency-Key` 提交两次；同键换请求体 | `t12_sameIdempotencyKeyReplays` | 响应相同，第二次带 `Idempotent-Replayed: true`，只有一个流程实例；换请求体 `40904` |
| T13 | 重复提交后李研的通知；`rd_emp_chen` 标记李研的通知 | `t13_singleTaskAssignedAndNoCrossUserAccess` | 只有一条 `TASK_ASSIGNED`；陈工 404 且通知仍未读 |
| T14 | 提交报销后管理员把企业负责人阈值改为 5000 元并发布 | `t14_publishedVersionDoesNotRewriteSubmittedApplications` | 旧单仍绑定旧版本、节点不变；新单按新阈值经过企业负责人；发布写入审计 |
| T15 | `pending_he` 登录；错误密码 | `t15_pendingRegistrationCannotLogIn` | 403 / `40104`；错误密码 `40103` |
| T16 | 已通过的单再次批准、撤回 | `t16_finishedApplicationIsImmutable` | 409 |

## 3. 这次改动容易出错的地方

- `InvoiceParserTest`、`InvoiceTextExtractorTest` 和 `InvoiceOcrApiTest` 共 32 项。检查价税合计、扫描页、文字提取、模糊字段、超时和附件权限。电脑和手机另测只写入勾选项，以及取消后才返回的结果不能再改表单。
- `DelegationIntegrationTest` 和 `DelegatedCountersignTest` 共 22 项。检查日期边界、并发创建、委托撤销、转委托、自审和同一人重复投票。
- `QuoteDateRemarksTest` 共 11 项。其中一例把 PNG 放到另一家供应商那一行。这一行只有 PDF，仍然不能提交。给这一行补上 JPEG 后才能提交。线下报价只传 PDF 可以通过。
- `cards.spec.ts` 共 4 项。工作台收到新通知后更新待办，忽略迟到的旧查询结果。退出后再登录，不能沿用上一位用户的数据。部署时还核对了服务器发出的待办通知，原演示录像没有重拍。
- 移动端 `appList.test.mjs` 检查日期查询。只选一天、只填开始或结束日期都能查询。起止日颠倒时不能查。切换到草稿会清除日期，收到新消息不会重置已经确认的搜索词。

## 4. 在本机复测

从项目根目录执行。后端需要 JDK 17、Maven 和可用的 Docker，前端需要 Node.js 22 或 24。首次运行要联网下载依赖。

要让 Maven 运行真实图片识别测试，先在运行 Maven 的机器上安装 Tesseract、简体中文和英语语言包、DejaVu Sans 与 Noto Sans CJK SC。`tesseract --list-langs` 应列出 `chi_sim`、`eng`。少了 `-Deas.ocr.live=true`，这 1 项测试会跳过。

```sh
(cd backend && mvn test -Deas.ocr.live=true)
(cd frontend && npm ci && npm test && npm run lint && npm run build)
(cd mobile && npm ci && npm test && npm run typecheck && npm run build:h5 && npm run build:mp-weixin)
```

默认由 Testcontainers 启动 `postgres:16-alpine`。也可以设置 `EAS_TEST_PG_URL`、`EAS_TEST_PG_USER` 和 `EAS_TEST_PG_PASSWORD`，连接单独的 PostgreSQL 16 测试实例。账号需要建库权限。测试程序创建随机命名的临时库，用完删除。两种方式都不可用时，数据库测试会报错。

本次使用后一种方式。后端实际执行 `mvn -o -B package -Deas.ocr.live=true`，本机已有依赖缓存。首次复测不要加 `-o`。
