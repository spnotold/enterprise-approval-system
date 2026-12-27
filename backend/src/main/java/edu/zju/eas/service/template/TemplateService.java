package edu.zju.eas.service.template;

import edu.zju.eas.common.Jsons;
import edu.zju.eas.dto.template.TemplateDtos.*;
import edu.zju.eas.model.template.*;
import edu.zju.eas.repository.ProcessTemplateMapper;
import edu.zju.eas.repository.ProcessTemplateVersionMapper;
import edu.zju.eas.response.BizException;
import edu.zju.eas.response.ErrorCode;
import edu.zju.eas.response.FieldError;
import edu.zju.eas.security.Perms;
import edu.zju.eas.service.AuditService;
import edu.zju.eas.service.DepartmentService;
import edu.zju.eas.service.admin.AdminSupport;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.BeanPropertyRowMapper;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.util.*;
import static edu.zju.eas.service.admin.AdminSupport.*;

@Service
@RequiredArgsConstructor
public class TemplateService {
    private final JdbcTemplate jdbc;
    private final ProcessTemplateMapper templates;
    private final ProcessTemplateVersionMapper versions;
    private final DepartmentService depts;
    private final TemplatePublishValidator checker;
    private final AdminSupport support;
    private final AuditService audit;

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public List<Option> available(){
        var user=require(Perms.APP_CREATE);
        return jdbc.query("""
                SELECT t.* FROM process_template t JOIN process_template_version v ON v.id=t.current_version_id
                WHERE t.enabled AND v.template_id=t.id AND v.status='PUBLISHED'
                AND (NOT EXISTS(SELECT 1 FROM process_template_dept d WHERE d.template_id=t.id)
                     OR EXISTS(SELECT 1 FROM process_template_dept d WHERE d.template_id=t.id AND d.dept_id=?))
                ORDER BY t.sort_order,t.id
                """,
                (r,n)->new Option(r.getLong("id"),r.getString("code"),r.getString("name"),
                        r.getString("description"),r.getString("category"),r.getString("biz_type")),
                user.deptId());
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Detail current(Long id){
        var user=require(Perms.APP_CREATE);
        ProcessTemplate tpl=load(id);
        // 停用的、没发布过的或者不在适用部门里的，统一当不存在处理，不暴露模板信息
        if(!Boolean.TRUE.equals(tpl.getEnabled())||tpl.getCurrentVersionId()==null||!allow(id,user.deptId()))
            throw BizException.notFound();
        ProcessTemplateVersion ver=raw(tpl.getCurrentVersionId());
        if(ver==null||!id.equals(ver.getTemplateId())||!ProcessTemplateVersion.PUBLISHED.equals(ver.getStatus()))
            throw BizException.notFound();
        return new Detail(id,tpl.getCode(),tpl.getName(),tpl.getDescription(),tpl.getCategory(),
                tpl.getBizType(),ver.getId(),ver.getVersionNo(),ver.getFormSchema());
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public List<AdminItem> list(){
        require(Perms.ADMIN_TEMPLATE);
        List<Long> ids=jdbc.queryForList("SELECT id FROM process_template ORDER BY sort_order,id",Long.class);
        List<AdminItem> res=new ArrayList<>(ids.size());
        for(int i=0;i<ids.size();i++) res.add(item(ids.get(i)));
        return res;
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public AdminDetail get(Long id){
        require(Perms.ADMIN_TEMPLATE);
        return detail(id);
    }

    @Transactional
    public AdminDetail create(Create req){
        var user=require(Perms.ADMIN_TEMPLATE);
        support.lock();
        checkDepts(req.deptIds());
        ProcessTemplate tpl=new ProcessTemplate();
        tpl.setCode(req.code());
        tpl.setName(req.name().trim());
        tpl.setDescription(req.description());
        tpl.setCategory(ProcessTemplate.CUSTOM);
        tpl.setBizType("CUSTOM");
        tpl.setEnabled(false);
        tpl.setSortOrder(0);
        tpl.setCreatedBy(user.id());
        templates.insert(tpl);
        saveDepts(tpl.getId(),req.deptIds());
        addDraft(tpl,null,user.id());
        AdminDetail now=detail(tpl.getId());
        audit.write("TEMPLATE_CREATE","TEMPLATE",tpl.getId().toString(),null,now,"新建自定义模板");
        return now;
    }

    @Transactional
    public AdminDetail update(Long id,Update req){
        require(Perms.ADMIN_TEMPLATE);
        lock(id);
        AdminDetail old=detail(id);
        checkDepts(req.deptIds());
        jdbc.update("UPDATE process_template SET name=?,description=? WHERE id=?",req.name().trim(),req.description(),id);
        saveDepts(id,req.deptIds());
        AdminDetail now=detail(id);
        audit.write("TEMPLATE_UPDATE","TEMPLATE",id.toString(),old,now,"修改模板基本资料及适用部门");
        return now;
    }

    @Transactional
    public AdminDetail setEnabled(Long id,boolean on,String rawReason){
        require(Perms.ADMIN_TEMPLATE);
        lock(id);
        String reason=requiredReason(rawReason);
        AdminDetail old=detail(id);
        if(on){
            ProcessTemplate tpl=load(id);
            ProcessTemplateVersion ver=tpl.getCurrentVersionId()==null?null:raw(tpl.getCurrentVersionId());
            if(ver==null||!id.equals(ver.getTemplateId())||!ProcessTemplateVersion.PUBLISHED.equals(ver.getStatus()))
                throw BizException.rule("id","TPL_NOT_PUBLISHED","请先发布有效模板版本");
            fail(checker.validate(tpl,ver,deptIds(id)));
        }
        jdbc.update("UPDATE process_template SET enabled=? WHERE id=?",on,id);
        AdminDetail now=detail(id);
        audit.write(on?"TEMPLATE_ENABLE":"TEMPLATE_DISABLE","TEMPLATE",id.toString(),old,now,reason);
        return now;
    }

    @Transactional
    public VersionDetail createDraft(Long id){
        var user=require(Perms.ADMIN_TEMPLATE);
        lock(id);
        ProcessTemplate tpl=load(id);
        // 已经有草稿就直接复用，不重复建
        Long did=draftId(id);
        if(did!=null) return version(did);
        ProcessTemplateVersion src=tpl.getCurrentVersionId()==null?null:raw(tpl.getCurrentVersionId());
        ProcessTemplateVersion ver=addDraft(tpl,src,user.id());
        VersionDetail now=version(ver.getId());
        touch(id);
        audit.write("TEMPLATE_DRAFT_CREATE","TEMPLATE",id.toString(),null,now,"复制发布版本创建草稿");
        return now;
    }

    @Transactional
    public VersionDetail saveDraft(Long id,Draft req){
        require(Perms.ADMIN_TEMPLATE);
        lock(id);
        Long did=needDraft(id);
        VersionDetail old=version(did);
        ProcessTemplate tpl=load(id);
        // 内置模板表单锁死了，只放行节点改动
        if(ProcessTemplate.BUILTIN.equals(tpl.getCategory())&&(!Objects.equals(tpl.getBizType(),req.formSchema().getBuiltin())
                ||req.formSchema().getFields()==null||!req.formSchema().getFields().isEmpty()))
            throw BizException.rule("formSchema","TPL_FIELD_INVALID","内置模板表单固定，只能修改节点配置");
        // 草稿随便暂存，真发布的时候再统一把问题全揪出来
        int rows=jdbc.update("UPDATE process_template_version SET form_schema=?::jsonb,node_config=?::jsonb WHERE id=? AND status='DRAFT'",
                Jsons.write(req.formSchema()),Jsons.write(req.nodeConfig()),did);
        if(rows!=1) throw BizException.stateChanged();
        touch(id);
        VersionDetail now=version(did);
        audit.write("TEMPLATE_DRAFT_SAVE","TEMPLATE",id.toString(),old,now,"保存模板草稿");
        return now;
    }

    @Transactional
    public void discardDraft(Long id){
        require(Perms.ADMIN_TEMPLATE);
        lock(id);
        Long did=needDraft(id);
        VersionDetail old=version(did);
        int rows=jdbc.update("DELETE FROM process_template_version WHERE id=? AND status='DRAFT'",did);
        if(rows!=1) throw BizException.stateChanged();
        touch(id);
        audit.write("TEMPLATE_DRAFT_DISCARD","TEMPLATE",id.toString(),old,null,"丢弃模板草稿");
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public List<ValidationIssue> validate(Long id){
        require(Perms.ADMIN_TEMPLATE);
        ProcessTemplate tpl=load(id);
        Long did=draftId(id);
        if(did==null) return List.of(new ValidationIssue("TPL_BASIC","draft","没有可发布的草稿版本"));
        return checker.validate(tpl,raw(did),deptIds(id));
    }

    @Transactional
    public AdminDetail publish(Long id,String note){
        var user=require(Perms.ADMIN_TEMPLATE);
        lock(id);
        if(note==null||note.isBlank()||note.trim().length()>500)
            throw BizException.rule("changeNote","REASON_REQUIRED","发布必须填写1至500字变更说明");
        ProcessTemplate tpl=load(id);
        Long did=needDraft(id);
        ProcessTemplateVersion ver=raw(did);
        fail(checker.validate(tpl,ver,deptIds(id)));
        AdminDetail old=detail(id);
        // 先把旧的发布版归档掉，不然数据库那个单发布版唯一索引会直接报错
        jdbc.update("UPDATE process_template_version SET status='ARCHIVED' WHERE template_id=? AND status='PUBLISHED'",id);
        int rows=jdbc.update("UPDATE process_template_version SET status='PUBLISHED',change_note=?,published_by=?,published_at=now() WHERE id=? AND status='DRAFT'",
                note.trim(),user.id(),did);
        if(rows!=1) throw BizException.stateChanged();
        jdbc.update("UPDATE process_template SET current_version_id=? WHERE id=?",did,id);
        AdminDetail now=detail(id);
        audit.write("TEMPLATE_PUBLISH","TEMPLATE",id.toString(),old,now,note.trim());
        return now;
    }

    private void lock(Long id){
        support.lock();
        if(jdbc.queryForList("SELECT id FROM process_template WHERE id=? FOR UPDATE",Long.class,id).isEmpty())
            throw BizException.notFound();
    }

    private ProcessTemplate load(Long id){
        return jdbc.query("SELECT * FROM process_template WHERE id=?",
                        BeanPropertyRowMapper.newInstance(ProcessTemplate.class),id)
                .stream().findFirst().orElseThrow(BizException::notFound);
    }

    private ProcessTemplateVersion raw(Long id){
        return jdbc.query("SELECT * FROM process_template_version WHERE id=?",(r,n)->{
            ProcessTemplateVersion ver=new ProcessTemplateVersion();
            ver.setId(r.getLong("id"));
            ver.setTemplateId(r.getLong("template_id"));
            ver.setVersionNo(r.getInt("version_no"));
            ver.setStatus(r.getString("status"));
            ver.setFormSchema(Jsons.read(r.getString("form_schema"),FormSchema.class));
            ver.setNodeConfig(Jsons.read(r.getString("node_config"),NodeConfig.class));
            return ver;
        },id).stream().findFirst().orElse(null);
    }

    private List<Long> deptIds(Long id){
        return jdbc.queryForList("SELECT dept_id FROM process_template_dept WHERE template_id=? ORDER BY dept_id",Long.class,id);
    }

    private boolean allow(Long id,Long dept){
        List<Long> ids=deptIds(id);
        return ids.isEmpty()||ids.contains(dept);
    }

    private void checkDepts(List<Long> ids){
        if(ids==null||ids.size()>1000||new HashSet<>(ids).size()!=ids.size())
            throw BizException.rule("deptIds","TPL_BASIC","适用部门不得重复或超过1000个");
        for(int i=0;i<ids.size();i++) depts.requireEnabled(ids.get(i));
    }

    private void saveDepts(Long id,List<Long> ids){
        jdbc.update("DELETE FROM process_template_dept WHERE template_id=?",id);
        for(int i=0;i<ids.size();i++)
            jdbc.update("INSERT INTO process_template_dept(template_id,dept_id) VALUES(?,?)",id,ids.get(i));
    }

    private Long draftId(Long id){
        return jdbc.queryForList("SELECT id FROM process_template_version WHERE template_id=? AND status='DRAFT'",Long.class,id)
                .stream().findFirst().orElse(null);
    }

    private Long needDraft(Long id){
        Long did=draftId(id);
        if(did==null) throw BizException.rule("draft","TPL_BASIC","请先创建模板草稿");
        return did;
    }

    private ProcessTemplateVersion addDraft(ProcessTemplate tpl,ProcessTemplateVersion src,Long uid){
        ProcessTemplateVersion ver=new ProcessTemplateVersion();
        ver.setTemplateId(tpl.getId());
        ver.setVersionNo(jdbc.queryForObject("SELECT COALESCE(max(version_no),0)+1 FROM process_template_version WHERE template_id=?",Integer.class,tpl.getId()));
        ver.setStatus(ProcessTemplateVersion.DRAFT);
        ver.setCreatedBy(uid);
        FormSchema form=new FormSchema();
        if(ProcessTemplate.BUILTIN.equals(tpl.getCategory())) form.setBuiltin(tpl.getBizType());
        ver.setFormSchema(src==null?form:Jsons.read(Jsons.write(src.getFormSchema()),FormSchema.class));
        ver.setNodeConfig(src==null?new NodeConfig():Jsons.read(Jsons.write(src.getNodeConfig()),NodeConfig.class));
        versions.insert(ver);
        return ver;
    }

    private void touch(Long id){
        jdbc.update("UPDATE process_template SET updated_at=now() WHERE id=?",id);
    }

    private VersionDetail version(Long id){
        return jdbc.query("""
                SELECT v.*,u.real_name publisher FROM process_template_version v LEFT JOIN sys_user u ON u.id=v.published_by WHERE v.id=?
                """,
                (r,n)->new VersionDetail(r.getLong("id"),r.getInt("version_no"),r.getString("status"),r.getString("change_note"),
                        time(r,"created_at"),time(r,"published_at"),r.getString("publisher"),
                        Jsons.read(r.getString("form_schema"),FormSchema.class),
                        Jsons.read(r.getString("node_config"),NodeConfig.class)),id)
                .stream().findFirst().orElseThrow(BizException::notFound);
    }

    private AdminItem item(Long id){
        ProcessTemplate tpl=load(id);
        List<Long> ids=deptIds(id);
        List<String> names=new ArrayList<>(ids.size());
        for(int i=0;i<ids.size();i++) names.add(depts.name(ids.get(i)));
        Integer no=tpl.getCurrentVersionId()==null?null:raw(tpl.getCurrentVersionId()).getVersionNo();
        long total=jdbc.queryForObject("SELECT count(*) FROM application WHERE template_id=? AND deleted_at IS NULL",Long.class,id);
        return new AdminItem(id,tpl.getCode(),tpl.getName(),tpl.getDescription(),tpl.getCategory(),tpl.getBizType(),
                Boolean.TRUE.equals(tpl.getEnabled()),ids,names,no,draftId(id)!=null,total,tpl.getUpdatedAt());
    }

    private AdminDetail detail(Long id){
        AdminItem cur=item(id);
        ProcessTemplate tpl=load(id);
        Long did=draftId(id);
        List<VersionBrief> list=jdbc.query("""
                SELECT v.*,u.real_name publisher FROM process_template_version v LEFT JOIN sys_user u ON u.id=v.published_by WHERE v.template_id=? ORDER BY v.version_no DESC
                """,
                (r,n)->new VersionBrief(r.getLong("id"),r.getInt("version_no"),r.getString("status"),
                        r.getString("change_note"),time(r,"created_at"),time(r,"published_at"),r.getString("publisher")),id);
        return new AdminDetail(cur.id(),cur.code(),cur.name(),cur.description(),cur.category(),cur.bizType(),
                cur.enabled(),cur.deptIds(),cur.deptNames(),cur.currentVersionNo(),cur.hasDraft(),cur.usageCount(),
                cur.updatedAt(),list,tpl.getCurrentVersionId()==null?null:version(tpl.getCurrentVersionId()),
                did==null?null:version(did));
    }

    private void fail(List<ValidationIssue> list){
        if(list.isEmpty()) return;
        List<FieldError> errs=new ArrayList<>(list.size());
        for(int i=0;i<list.size();i++){
            ValidationIssue cur=list.get(i);
            errs.add(new FieldError(cur.path(),cur.code(),cur.message()));
        }
        throw new BizException(ErrorCode.BIZ_RULE,null,errs);
    }
}
