package edu.zju.eas.service.template;

import edu.zju.eas.common.Jsons;
import edu.zju.eas.common.Times;
import edu.zju.eas.dto.template.TemplateDtos.ValidationIssue;
import edu.zju.eas.model.org.Department;
import edu.zju.eas.model.org.SysUser;
import edu.zju.eas.model.template.*;
import edu.zju.eas.repository.AuthQueryMapper;
import edu.zju.eas.repository.DepartmentMapper;
import edu.zju.eas.repository.FlowQueryMapper;
import edu.zju.eas.repository.SysUserMapper;
import edu.zju.eas.security.Perms;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.*;
import java.util.regex.Pattern;

@Component
@RequiredArgsConstructor
public class TemplatePublishValidator {
    private final DepartmentMapper depts;
    private final SysUserMapper users;
    private final FlowQueryMapper flow;
    private final AuthQueryMapper perms;

    // 这些名字和主表字段或者 JS 原型冲突，干脆全禁掉省事
    private static final Set<String> RESERVED=Set.of(
            "amountcents","naturaldays","id","applicationid","applicantid","deptid","status","version",
            "templateid","templateversionid","createdat","submittedat","finishedat","__proto__","constructor","prototype");
    private static final Set<String> MIME=Set.of("image/jpeg","image/png","application/pdf");
    private static final Set<String> ROLES=Set.of("EMPLOYEE","DEPT_HEAD","FINANCE_APPROVER","ENTERPRISE_HEAD");
    private static final Map<String,Set<String>> RULES=Map.of(
            "TEXT",Set.of("minLength","maxLength","patternPreset","pattern","patternMessage"),
            "TEXTAREA",Set.of("minLength","maxLength"),
            "NUMBER",Set.of("min","max","precision","step"),
            "AMOUNT",Set.of("minCents","maxCents"),
            "DATE",Set.of("earliest","latest","notBefore"),
            "RADIO",Set.of(),
            "ATTACHMENT",Set.of("maxCount","allowedTypes","maxSizeMb"));

    public List<ValidationIssue> validate(ProcessTemplate tpl,ProcessTemplateVersion ver,List<Long> ids){
        List<ValidationIssue> out=new ArrayList<>();
        if(empty(tpl.getName())||tpl.getName().trim().length()<2||tpl.getName().length()>50
                ||tpl.getCode()==null||!tpl.getCode().matches("[A-Za-z][A-Za-z0-9_]{1,49}")
                ||(tpl.getDescription()!=null&&tpl.getDescription().length()>500))
            add(out,"TPL_BASIC","name","模板名称、编码或说明不合法");
        if(ids==null){
            add(out,"TPL_BASIC","deptIds","适用部门配置缺失");
            ids=List.of();
        }
        if(new HashSet<>(ids).size()!=ids.size()) add(out,"TPL_BASIC","deptIds","适用部门不得重复");
        List<Department> scope=ids.isEmpty()?depts.listActive():new ArrayList<>();
        for(int i=0;i<ids.size();i++){
            Long did=ids.get(i);
            Department dep=did==null?null:depts.selectById(did);
            if(dep==null||dep.getDeletedAt()!=null) add(out,"TPL_BASIC","deptIds","适用部门不存在或已删除");
            else scope.add(dep);
        }

        FormSchema form=ver==null?null:ver.getFormSchema();
        if(form==null){
            add(out,"TPL_FIELD_EMPTY","fields","缺少表单定义");
            form=new FormSchema();
        }
        List<FormField> list=form.getFields()==null?List.of():form.getFields();
        boolean builtin=ProcessTemplate.BUILTIN.equals(tpl.getCategory());
        if(builtin){
            if(!Objects.equals(form.getBuiltin(),tpl.getBizType())||!list.isEmpty())
                add(out,"TPL_FIELD_INVALID","formSchema","内置模板表单固定，不得改为自定义字段");
        } else {
            if(form.getBuiltin()!=null) add(out,"TPL_FIELD_INVALID","formSchema.builtin","自定义模板不得声明内置表单");
            if(list.isEmpty()) add(out,"TPL_FIELD_EMPTY","fields","自定义模板至少需要一个字段");
        }
        if(list.size()>100) add(out,"TPL_FIELD_INVALID","fields","字段数量不得超过100个");

        Map<String,FormField> map=new LinkedHashMap<>();
        Set<String> seen=new HashSet<>();
        int total=0;
        for(int i=0;i<list.size();i++){
            FormField cur=list.get(i);
            String pos="fields["+i+"]";
            if(cur==null){
                add(out,"TPL_FIELD_INVALID",pos,"字段不得为空");
                continue;
            }
            if(cur.getKey()==null||!cur.getKey().matches("[A-Za-z][A-Za-z0-9_]{0,49}"))
                add(out,"TPL_FIELD_INVALID",pos+".key","字段标识须以字母开头，最长50位");
            else {
                // 不区分大小写判重，免得后面 JSON 取值撞车
                String low=cur.getKey().toLowerCase(Locale.ROOT);
                if(!seen.add(low)||RESERVED.contains(low))
                    add(out,"TPL_FIELD_KEY_DUP",pos+".key","字段标识重复或使用保留字");
                map.put(cur.getKey(),cur);
            }
            if(empty(cur.getLabel())||cur.getLabel().length()>50)
                add(out,"TPL_FIELD_INVALID",pos+".label","字段名称须为1至50字");
            if(cur.getType()==null||!FormField.TYPES.contains(cur.getType())){
                add(out,"TPL_FIELD_INVALID",pos+".type","字段类型不合法");
                continue;
            }
            if((cur.getPlaceholder()!=null&&cur.getPlaceholder().length()>200)
                    ||(cur.getHelp()!=null&&cur.getHelp().length()>500))
                add(out,"TPL_FIELD_INVALID",pos,"占位提示或帮助文字过长");
            if(cur.isStatAmount()){
                total++;
                if(!FormField.AMOUNT.equals(cur.getType()))
                    add(out,"TPL_FIELD_INVALID",pos+".statAmount","只有金额字段可以作为统计金额");
            }
            if(FormField.RADIO.equals(cur.getType())){
                List<FieldOption> opts=cur.getOptions();
                Set<String> vals=new HashSet<>();
                if(opts==null||opts.size()<2||opts.size()>20)
                    add(out,"TPL_FIELD_INVALID",pos+".options","单选需要2至20个选项");
                if(opts!=null){
                    for(int j=0;j<opts.size();j++){
                        FieldOption opt=opts.get(j);
                        if(opt==null||empty(opt.getValue())||empty(opt.getLabel())
                                ||opt.getValue().length()>100||opt.getLabel().length()>100
                                ||!opt.getValue().equals(opt.getValue().trim())||!vals.add(opt.getValue()))
                            add(out,"TPL_FIELD_INVALID",pos+".options","选项名称和值须为1至100字，值无首尾空白且唯一");
                    }
                }
            } else if(cur.getOptions()!=null&&!cur.getOptions().isEmpty()){
                add(out,"TPL_FIELD_INVALID",pos+".options","只有单选字段可配置选项");
            }
            checkRules(cur,pos,out);
        }
        if(total>1) add(out,"TPL_FIELD_INVALID","fields","至多一个统计金额字段");
        for(int i=0;i<list.size();i++){
            FormField cur=list.get(i);
            if(cur==null||cur.getRules()==null||cur.getRules().getNotBefore()==null) continue;
            String ref=cur.getRules().getNotBefore();
            FormField other=map.get(ref);
            if(other==null||!FormField.DATE.equals(other.getType())||Objects.equals(cur.getKey(),ref))
                add(out,"TPL_FIELD_INVALID","fields["+i+"].rules.notBefore","引用必须指向另一个日期字段");
        }

        NodeConfig cfg=ver==null?null:ver.getNodeConfig();
        List<NodeDef> nodes=cfg==null||cfg.getNodes()==null?List.of():cfg.getNodes();
        if(nodes.size()<2||nodes.size()>10) add(out,"TPL_NODE_COUNT","nodes","必须配置2至10个顺序审批节点");
        Set<String> keys=new HashSet<>();
        boolean must=false;
        for(int i=0;i<nodes.size();i++){
            NodeDef node=nodes.get(i);
            String pos="nodes["+i+"]";
            if(node==null){
                add(out,"TPL_NODE_INCOMPLETE",pos,"节点不得为空");
                continue;
            }
            if(empty(node.getNodeKey())||!node.getNodeKey().matches("[A-Za-z][A-Za-z0-9_]{0,31}")
                    ||!keys.add(node.getNodeKey().toLowerCase(Locale.ROOT)))
                add(out,"TPL_CYCLE",pos+".nodeKey","顺序节点的标识须为1至32位且不得重复");
            if(empty(node.getName())||node.getName().length()>50)
                add(out,"TPL_NODE_INCOMPLETE",pos+".name","节点名称须为1至50字");
            String mode=node.modeOrDefault();
            if(!List.of(NodeDef.SINGLE,NodeDef.COUNTERSIGN,NodeDef.OR_SIGN).contains(mode))
                add(out,"TPL_NODE_INCOMPLETE",pos+".mode","不支持的审批模式");
            if(node.getTimeoutHours()!=null&&(node.getTimeoutHours()<1||node.getTimeoutHours()>8760))
                add(out,"TPL_NODE_INCOMPLETE",pos+".timeoutHours","节点超时须为1至8760小时");
            checkApprover(node.getApproverRule(),mode,scope,pos+".approverRule",out);
            if(node.getFallbackRule()!=null)
                checkApprover(node.getFallbackRule(),NodeDef.SINGLE,scope,pos+".fallbackRule",out);
            if(node.getCondition()==null) must=true;
            else checkCond(node.getCondition(),map,builtin,pos+".condition",out);
        }
        // 至少得留一个无条件节点，不然条件全不中就成空流程了
        if(!must) add(out,"TPL_ALL_SKIPPABLE","nodes","至少一个节点必须无条件执行");
        return List.copyOf(out);
    }

    private void checkRules(FormField cur,String pos,List<ValidationIssue> out){
        FieldRules rule=cur.rulesOrEmpty();
        String pre=pos+".rules";
        Jsons.tree(rule).fieldNames().forEachRemaining(key->{
            if(!RULES.get(cur.getType()).contains(key))
                add(out,"TPL_FIELD_INVALID",pre+"."+key,"校验规则与字段类型不匹配");
        });
        try{
            switch(cur.getType()){
                case "TEXT","TEXTAREA" -> {
                    int cap=FormField.TEXT.equals(cur.getType())?200:2000;
                    if((rule.getMinLength()!=null&&(rule.getMinLength()<0||rule.getMinLength()>cap))
                            ||(rule.getMaxLength()!=null&&(rule.getMaxLength()<1||rule.getMaxLength()>cap))
                            ||(rule.getMinLength()!=null&&rule.getMaxLength()!=null&&rule.getMinLength()>rule.getMaxLength()))
                        throw new IllegalArgumentException();
                    if(rule.getPatternPreset()!=null&&!List.of("MOBILE","EMAIL").contains(rule.getPatternPreset()))
                        throw new IllegalArgumentException();
                    if(rule.getPattern()!=null){
                        if(rule.getPattern().isBlank()||rule.getPattern().length()>500||rule.getPatternPreset()!=null)
                            throw new IllegalArgumentException();
                        Pattern.compile(rule.getPattern());
                    }
                    if(rule.getPatternMessage()!=null&&(rule.getPatternMessage().isBlank()||rule.getPatternMessage().length()>200
                            ||(rule.getPattern()==null&&rule.getPatternPreset()==null)))
                        throw new IllegalArgumentException();
                }
                case "NUMBER" -> {
                    BigDecimal min=num(rule.getMin());
                    BigDecimal max=num(rule.getMax());
                    BigDecimal step=num(rule.getStep());
                    if((min!=null&&max!=null&&min.compareTo(max)>0)
                            ||(step!=null&&step.signum()<=0)
                            ||(rule.getPrecision()!=null&&(rule.getPrecision()<0||rule.getPrecision()>4)))
                        throw new IllegalArgumentException();
                    int prec=rule.getPrecision()==null?4:rule.getPrecision();
                    List<BigDecimal> vals=Arrays.asList(min,max,step);
                    for(int i=0;i<vals.size();i++){
                        BigDecimal val=vals.get(i);
                        if(val!=null&&Math.max(0,val.stripTrailingZeros().scale())>prec)
                            throw new IllegalArgumentException();
                    }
                }
                case "AMOUNT" -> {
                    if((rule.getMinCents()!=null&&rule.getMinCents()<0)
                            ||(rule.getMaxCents()!=null&&rule.getMaxCents()<0)
                            ||(rule.getMinCents()!=null&&rule.getMaxCents()!=null&&rule.getMinCents()>rule.getMaxCents()))
                        throw new IllegalArgumentException();
                }
                case "DATE" -> {
                    LocalDate min=day(rule.getEarliest());
                    LocalDate max=day(rule.getLatest());
                    if(min!=null&&max!=null&&min.isAfter(max)) throw new IllegalArgumentException();
                }
                case "ATTACHMENT" -> {
                    if((rule.getMaxCount()!=null&&(rule.getMaxCount()<1||rule.getMaxCount()>10))
                            ||(rule.getMaxSizeMb()!=null&&(rule.getMaxSizeMb()<1||rule.getMaxSizeMb()>10)))
                        throw new IllegalArgumentException();
                    List<String> types=rule.getAllowedTypes();
                    if(types!=null){
                        if(types.isEmpty()||new HashSet<>(types).size()!=types.size()) throw new IllegalArgumentException();
                        for(int i=0;i<types.size();i++){
                            if(types.get(i)==null||!MIME.contains(types.get(i))) throw new IllegalArgumentException();
                        }
                    }
                }
                default -> {}
            }
        }catch(RuntimeException e){
            add(out,"TPL_FIELD_INVALID",pre,"字段规则无效：检查范围、精度、正则、日期或附件限制");
        }
    }

    private void checkApprover(ApproverRule rule,String mode,List<Department> scope,String pos,List<ValidationIssue> out){
        if(rule==null||rule.getType()==null){
            add(out,"TPL_NODE_INCOMPLETE",pos,"请配置审批人规则");
            return;
        }
        boolean single=NodeDef.SINGLE.equals(mode);
        switch(rule.getType()){
            case ApproverRule.SPECIFIED_USER -> {
                List<Long> ids=rule.getUserIds();
                boolean multi=ids!=null&&!ids.isEmpty();
                if(rule.getRoleCode()!=null||(rule.getUserId()!=null&&multi)||(rule.getUserId()==null&&!multi)
                        ||(single&&multi&&ids.size()!=1)){
                    add(out,"TPL_NODE_INCOMPLETE",pos,"指定用户规则须配置明确的单人或多人候选名单");
                    return;
                }
                List<Long> cand=multi?ids:List.of(rule.getUserId());
                if(cand.size()>100||new HashSet<>(cand).size()!=cand.size())
                    add(out,"TPL_APPROVER_INVALID",pos,"候选审批人重复或超过100人");
                for(int i=0;i<cand.size();i++){
                    if(!okUser(cand.get(i)))
                        add(out,"TPL_APPROVER_INVALID",pos,"每位候选审批人必须存在、已启用且可参与业务审批");
                }
            }
            case ApproverRule.APPLICANT_DEPT_HEAD -> {
                if(!single||rule.getUserId()!=null||rule.getUserIds()!=null||rule.getRoleCode()!=null)
                    add(out,"TPL_NODE_INCOMPLETE",pos,"部门负责人规则仅支持单人审批，不能混用用户或角色配置");
                if(scope.isEmpty()) add(out,"TPL_APPROVER_INVALID",pos,"没有可用的适用部门");
                for(int i=0;i<scope.size();i++){
                    Department dep=scope.get(i);
                    if(!okUser(dep.getHeadUserId()))
                        add(out,"TPL_APPROVER_INVALID",pos,"部门“"+dep.getName()+"”未设置有效负责人");
                }
            }
            case ApproverRule.ROLE -> {
                if(rule.getRoleCode()==null||!ROLES.contains(rule.getRoleCode())
                        ||rule.getUserId()!=null||rule.getUserIds()!=null){
                    add(out,"TPL_NODE_INCOMPLETE",pos,"角色规则不完整或角色不支持审批");
                    return;
                }
                if(single){
                    if(!okUser(flow.primaryHandlerOf(rule.getRoleCode())))
                        add(out,"TPL_APPROVER_INVALID",pos,"该角色没有有效主办人");
                } else {
                    List<Long> list=flow.holdersOf(rule.getRoleCode());
                    boolean bad=list.isEmpty();
                    for(int i=0;i<list.size()&&!bad;i++) if(!okUser(list.get(i))) bad=true;
                    if(bad) add(out,"TPL_APPROVER_INVALID",pos,"角色候选审批人为空或含无效账号");
                }
            }
            default -> add(out,"TPL_NODE_INCOMPLETE",pos,"未知的审批人规则");
        }
    }

    private boolean okUser(Long id){
        // 管理员只管后台配置不参与审批，这里顺手把 admin 过滤掉
        SysUser user=id==null?null:users.selectById(id);
        return user!=null&&SysUser.ACTIVE.equals(user.getStatus())
                &&!flow.isSysAdmin(id)&&perms.permissionCodes(id).contains(Perms.TASK_HANDLE);
    }

    private void checkCond(Condition cond,Map<String,FormField> map,boolean builtin,String path,List<ValidationIssue> out){
        if(!List.of("AND","OR").contains(cond.getLogic()==null?"":cond.getLogic())
                ||cond.getRules()==null||cond.getRules().isEmpty()||cond.getRules().size()>50){
            add(out,"TPL_CONDITION_REF",path,"条件须有AND/OR逻辑及1至50条规则");
            return;
        }
        for(int i=0;i<cond.getRules().size();i++){
            ConditionRule rule=cond.getRules().get(i);
            String pos=path+".rules["+i+"]";
            if(rule==null){
                add(out,"TPL_CONDITION_REF",pos,"条件规则不得为空");
                continue;
            }
            FormField field=map.get(rule.getVar());
            String type=field==null?null:field.getType();
            if(builtin&&"amountCents".equals(rule.getVar())) type="AMOUNT";
            if(builtin&&"naturalDays".equals(rule.getVar())) type="NUMBER";
            if(type==null||!Set.of("NUMBER","AMOUNT","DATE","RADIO").contains(type)
                    ||rule.getOp()==null||!ConditionRule.OPS.contains(rule.getOp())){
                add(out,"TPL_CONDITION_REF",pos,"条件引用的字段或运算符无效");
                continue;
            }
            if("RADIO".equals(type)&&!List.of("EQ","NE","IN").contains(rule.getOp())){
                add(out,"TPL_CONDITION_REF",pos,"单选字段仅支持等于、不等于、属于");
                continue;
            }
            try{
                List<String> exp;
                if("IN".equals(rule.getOp())){
                    exp=rule.getValues();
                    if(exp==null||exp.isEmpty()||exp.size()>100||rule.getValue()!=null)
                        throw new IllegalArgumentException();
                } else {
                    if(rule.getValue()==null||rule.getValues()!=null) throw new IllegalArgumentException();
                    exp=List.of(rule.getValue());
                }
                for(int j=0;j<exp.size();j++){
                    String val=exp.get(j);
                    if(empty(val)) throw new IllegalArgumentException();
                    switch(type){
                        case "NUMBER" -> num(val);
                        case "AMOUNT" -> {if(Long.parseLong(val)<0) throw new IllegalArgumentException();}
                        case "DATE" -> LocalDate.parse(val);
                        case "RADIO" -> {
                            boolean hit=false;
                            if(field.getOptions()!=null){
                                for(int k=0;k<field.getOptions().size();k++){
                                    FieldOption opt=field.getOptions().get(k);
                                    if(opt!=null&&val.equals(opt.getValue())){hit=true;break;}
                                }
                            }
                            if(!hit) throw new IllegalArgumentException();
                        }
                        default -> throw new IllegalArgumentException();
                    }
                }
            }catch(RuntimeException e){
                add(out,"TPL_CONDITION_REF",pos,"条件值不能解析为字段类型或不在单选选项内");
            }
        }
    }

    private static BigDecimal num(String val){
        if(val==null) return null;
        if(val.length()>50||!val.matches("-?\\d+(\\.\\d+)?")) throw new IllegalArgumentException();
        return new BigDecimal(val);
    }

    private static LocalDate day(String val){
        if(val==null) return null;
        // 支持 TODAY+30 / TODAY-7 这种相对日期写法，偏移量最多 4 位防止填离谱的大数
        if(val.matches("TODAY([+-]\\d{1,4})?"))
            return LocalDate.now(Times.ZONE).plusDays(val.length()==5?0:Integer.parseInt(val.substring(5)));
        return LocalDate.parse(val);
    }

    private static boolean empty(String s){
        return s==null||s.isBlank();
    }

    private static void add(List<ValidationIssue> out,String code,String path,String msg){
        out.add(new ValidationIssue(code,path,msg));
    }
}
