-- 个人委托只在预览、提交时解析；不转办已有任务，不改动已提交的流程快照。
CREATE TABLE approval_delegation (
    id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    delegator_id  BIGINT NOT NULL REFERENCES sys_user (id),
    delegate_id   BIGINT NOT NULL REFERENCES sys_user (id),
    start_date    DATE NOT NULL,
    end_date      DATE NOT NULL,
    reason        VARCHAR(200) NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at    TIMESTAMPTZ,
    CONSTRAINT ck_delegation_people CHECK (delegator_id <> delegate_id),
    CONSTRAINT ck_delegation_period CHECK (end_date - start_date BETWEEN 0 AND 89),
    CONSTRAINT ck_delegation_reason CHECK (char_length(btrim(reason)) BETWEEN 5 AND 200)
);
CREATE INDEX idx_delegation_outgoing ON approval_delegation (delegator_id, end_date);
CREATE INDEX idx_delegation_incoming ON approval_delegation (delegate_id, end_date);

-- 审批规则、管理转办和个人委托共用同一资格判断，兼有业务角色的管理员也不能审批。
CREATE VIEW eligible_approver AS
SELECT u.id, u.real_name, u.dept_id
  FROM sys_user u
 WHERE u.status = 'ACTIVE'
   AND EXISTS (SELECT 1 FROM user_role ur
               JOIN role_permission rp ON rp.role_id = ur.role_id
               JOIN permission p ON p.id = rp.permission_id
               WHERE ur.user_id = u.id AND p.code = 'TASK_HANDLE')
   AND NOT EXISTS (SELECT 1 FROM user_role ur JOIN role r ON r.id = ur.role_id
                   WHERE ur.user_id = u.id AND r.code = 'SYS_ADMIN');

-- 多人节点可能有多份委托，不能截断原审批人、受托人或委托编号。
ALTER TABLE flow_node_instance ALTER COLUMN resolve_note TYPE TEXT;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'eas_app') THEN
        GRANT SELECT ON eligible_approver TO eas_app;
        REVOKE UPDATE, DELETE ON approval_delegation FROM eas_app;
        GRANT SELECT, INSERT, UPDATE (revoked_at) ON approval_delegation TO eas_app;
        GRANT USAGE, SELECT ON SEQUENCE approval_delegation_id_seq TO eas_app;
    END IF;
END $$;
