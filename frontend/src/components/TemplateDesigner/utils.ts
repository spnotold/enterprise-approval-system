import { toRaw, type InjectionKey } from 'vue'
import type {
  AppType,
  ApproverRule,
  Condition,
  ConditionOp,
  ConditionRule,
  FieldOption,
  FieldType,
  FormField,
  FormSchema,
  NodeDef,
  NodeMode,
  RoleCode,
  ValidationIssue,
} from '@/lib/types'
import { FIELD_TYPE_LABEL, ROLE_LABEL } from '@/lib/labels'
import { formatCents } from '@/lib/money'
import { isDateString, resolveDateToken } from '@/lib/datetime'
import { decimalPlaces, parseDecimal } from '@/lib/formSchema'
import { normalizePath } from '@/composables/useFieldErrors'

export const FIELD_TYPES:FieldType[]=['TEXT','TEXTAREA','NUMBER','AMOUNT','DATE','RADIO','ATTACHMENT']

export const FIELD_KEY_RE=/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/

export const RESERVED_KEYS=[
  'amountCents',
  'naturalDays',
  'title',
  'id',
  'appNo',
  'status',
  'version',
  'type',
  'applicant',
  'applicantId',
  'deptId',
  'templateId',
  'templateVersionId',
  'applicationId',
  'formValues',
  'createdAt',
  'updatedAt',
  'submittedAt',
  'finishedAt',
  'constructor',
  'prototype',
]

export const TEXT_MAX:Record<'TEXT'|'TEXTAREA',number>={TEXT:200,TEXTAREA:2000}

export const ATTACHMENT_TYPES:{value:string;label:string}[]=[
  {value:'image/jpeg',label:'JPEG 图片'},
  {value:'image/png',label:'PNG 图片'},
  {value:'application/pdf',label:'PDF 文件'},
]

export const APPROVER_ROLES:RoleCode[]=['DEPT_HEAD','FINANCE_APPROVER','ENTERPRISE_HEAD']

export const MIN_NODES=2
export const MAX_NODES=10
export const MAX_OPTIONS=20
export const MIN_OPTIONS=2

export const OP_SYMBOL:Record<ConditionOp,string>={
  EQ:'=',
  NE:'≠',
  GT:'>',
  GTE:'≥',
  LT:'<',
  LTE:'≤',
  IN:'属于',
}

export const ALL_OPS:ConditionOp[]=['EQ','NE','GT','GTE','LT','LTE','IN']
export const RADIO_OPS:ConditionOp[]=['EQ','NE','IN']

export const TPL_CODE_LABEL:Record<string,string>={
  TPL_BASIC:'基本信息',
  TPL_FIELD_KEY_DUP:'字段标识重复或为保留字',
  TPL_FIELD_INVALID:'字段规则不合法',
  TPL_FIELD_EMPTY:'缺少表单字段',
  TPL_NODE_COUNT:'节点数量',
  TPL_NODE_INCOMPLETE:'节点配置不完整',
  TPL_APPROVER_INVALID:'审批人无法解析',
  TPL_CONDITION_REF:'条件引用有误',
  TPL_ALL_SKIPPABLE:'所有节点都可能被跳过',
  TPL_CYCLE:'节点顺序有误',
}

export function clone<T>(v:T):T{
  return JSON.parse(JSON.stringify(v)) as T
}

// 给对象挂个自增号当 v-for 的 key，毕竟字段 key 随时可能被改或者撞重
const ids=new WeakMap<object,number>()
let seq=0

export function uidOf(o:object):number{
  const raw=toRaw(o)
  let id=ids.get(raw)
  if(id===undefined){
    id=++seq
    ids.set(raw,id)
  }
  return id
}

export const USER_NAMES_KEY:InjectionKey<Record<number,string>>=Symbol('templateDesignerUserNames')

export function userName(names:Record<number,string>|undefined,id:number|null|undefined):string{
  if(id==null) return '未选择'
  return names?.[id]??`用户 #${id}`
}

export function nextFieldKey(fields:FormField[]):string{
  const used=new Set<string>()
  for(let i=0;i<fields.length;i++) used.add((fields[i].key??'').toLowerCase())
  let num=1
  while(used.has(`field${num}`)) num++
  return `field${num}`
}

export function nextNodeKey(nodes:NodeDef[]):string{
  const used=new Set<string>()
  for(let i=0;i<nodes.length;i++) used.add((nodes[i].nodeKey??'').toUpperCase())
  let num=1
  while(used.has(`N${num}`)) num++
  return `N${num}`
}

function makeLabel(base:string,fields:FormField[]):string{
  const used=new Set<string>()
  for(let i=0;i<fields.length;i++) used.add(fields[i].label)
  if(!used.has(base)) return base
  let num=2
  while(used.has(`${base}${num}`)) num++
  return `${base}${num}`
}

export function newField(type:FieldType,fields:FormField[]):FormField{
  const cur:FormField={key:nextFieldKey(fields),label:makeLabel(FIELD_TYPE_LABEL[type],fields),type,required:false}
  if(type==='RADIO'){
    cur.options=[
      {value:'OPT1',label:'选项1'},
      {value:'OPT2',label:'选项2'},
    ]
  }
  if(type==='NUMBER') cur.rules={precision:4}
  if(type==='ATTACHMENT') cur.rules={maxCount:5,maxSizeMb:10}
  return cur
}

export function newNode(nodes:NodeDef[]):NodeDef{
  return {
    nodeKey:nextNodeKey(nodes),
    name:`审批节点${nodes.length+1}`,
    approverRule:{type:'APPLICANT_DEPT_HEAD'},
    mode:'SINGLE',
  }
}

export function nextOptionValue(opts:FieldOption[]):string{
  const used=new Set<string>()
  for(let i=0;i<opts.length;i++) used.add(opts[i].value)
  let num=opts.length+1
  while(used.has(`OPT${num}`)) num++
  return `OPT${num}`
}

export type VarKind='NUMBER'|'AMOUNT'|'DATE'|'RADIO'

export interface CondVar {
  key:string
  label:string
  kind:VarKind
  system:boolean
  options?:FieldOption[]
}

export function conditionVars(schema:FormSchema|null|undefined,builtin:AppType|null|undefined):CondVar[]{
  const list:CondVar[]=[]
  if(builtin==='EXPENSE'||builtin==='PURCHASE'){
    list.push({key:'amountCents',label:'申请金额',kind:'AMOUNT',system:true})
  }else if(builtin==='TRAVEL'){
    list.push({key:'amountCents',label:'差旅预算',kind:'AMOUNT',system:true})
    list.push({key:'naturalDays',label:'出差天数（自然日）',kind:'NUMBER',system:true})
  }
  const src=schema?.fields??[]
  for(let i=0;i<src.length;i++){
    const f=src[i]
    if(!f.key) continue
    if(f.type==='NUMBER'||f.type==='AMOUNT'||f.type==='DATE'||f.type==='RADIO'){
      list.push({key:f.key,label:f.label||f.key,kind:f.type,system:false,options:f.options})
    }
  }
  return list
}

export function opsFor(kind:VarKind|undefined):ConditionOp[]{
  return kind==='RADIO'?RADIO_OPS:ALL_OPS
}

function fmtVal(val:string|null|undefined,cv:CondVar|undefined):string{
  if(val===null||val===undefined||val==='') return '？'
  if(cv?.kind==='AMOUNT') return /^\d+$/.test(val)?`¥${formatCents(Number(val))}`:val
  if(cv?.kind==='RADIO'){
    const opts=cv.options??[]
    for(let i=0;i<opts.length;i++) if(opts[i].value===val) return opts[i].label
    return val
  }
  return val
}

export function conditionRuleText(rule:ConditionRule,vars:CondVar[]):string{
  let cv:CondVar|undefined
  for(let i=0;i<vars.length;i++) if(vars[i].key===rule.var){cv=vars[i];break}
  const name=cv?.label??(rule.var?`${rule.var}（不存在）`:'？')
  if(rule.op==='IN'){
    const arr=rule.values??[]
    const vals:string[]=[]
    for(let i=0;i<arr.length;i++) vals.push(fmtVal(arr[i],cv))
    return `${name} 属于 {${vals.length?vals.join('、'):'？'}}`
  }
  return `${name} ${OP_SYMBOL[rule.op]??rule.op} ${fmtVal(rule.value,cv)}`
}

export function conditionText(cond:Condition|null|undefined,vars:CondVar[]):string{
  if(!cond||!cond.rules?.length) return ''
  const sep=cond.logic==='OR'?' 或 ':' 且 '
  const out:string[]=[]
  for(let i=0;i<cond.rules.length;i++) out.push(conditionRuleText(cond.rules[i],vars))
  return out.join(sep)
}

export function isMultiMode(mode:NodeMode|undefined):boolean{
  return mode==='COUNTERSIGN'||mode==='OR_SIGN'
}

export function approverRuleText(
  rule:ApproverRule|null|undefined,
  mode:NodeMode|undefined,
  names?:Record<number,string>,
):string{
  if(!rule) return '未设置'
  switch(rule.type){
    case 'SPECIFIED_USER':{
      if(isMultiMode(mode)){
        const arr=rule.userIds??(rule.userId!=null?[rule.userId]:[])
        const out:string[]=[]
        for(let i=0;i<arr.length;i++) out.push(userName(names,arr[i]))
        return `指定用户：${out.length?out.join('、'):'未选择'}`
      }
      return `指定用户：${userName(names,rule.userId??rule.userIds?.[0]??null)}`
    }
    case 'APPLICANT_DEPT_HEAD':
      return '申请人部门负责人'
    case 'ROLE':
      return rule.roleCode
        ?`${ROLE_LABEL[rule.roleCode]??rule.roleCode}${isMultiMode(mode)?'（全部持有人）':'（主办人）'}`
        :'角色：未选择'
    default:
      return '未设置'
  }
}

export function approverRuleProblem(rule:ApproverRule|null|undefined,mode:NodeMode|undefined):string|null{
  if(!rule||!rule.type) return '请选择审批人规则'
  if(rule.type==='SPECIFIED_USER'){
    if(isMultiMode(mode)) return rule.userIds?.length?null:'请至少选择一名审批人'
    return rule.userId!=null?null:'请选择审批人'
  }
  if(rule.type==='APPLICANT_DEPT_HEAD'){
    // 部门负责人天然只有一个人，会签或签配这个没法算，干脆直接拦掉
    return isMultiMode(mode)?'部门负责人规则仅支持单人审批，会签 / 或签请改用指定用户或角色':null
  }
  if(rule.type==='ROLE') return rule.roleCode?null:'请选择角色'
  return null
}

export type ErrMap=Record<string,string[]>

function pushErr(map:ErrMap,path:string,msg:string){
  const list=(map[path]??=[])
  if(!list.includes(msg)) list.push(msg)
}

export function mergeErr(...maps:ErrMap[]):ErrMap{
  const out:ErrMap={}
  for(let i=0;i<maps.length;i++){
    const entries=Object.entries(maps[i])
    for(let j=0;j<entries.length;j++){
      const [key,list]=entries[j]
      for(let k=0;k<list.length;k++) pushErr(out,key,list[k])
    }
  }
  return out
}

export function errAt(map:ErrMap|undefined,sub:string):string{
  if(!map) return ''
  const out:string[]=[]
  const entries=Object.entries(map)
  for(let i=0;i<entries.length;i++){
    const [key,list]=entries[i]
    if(key===sub||(sub!==''&&(key.startsWith(`${sub}.`)||key.startsWith(`${sub}[`)))){
      for(let j=0;j<list.length;j++) if(!out.includes(list[j])) out.push(list[j])
    }
  }
  return out.join('；')
}

export function subErr(map:ErrMap|undefined,sub:string):ErrMap{
  const out:ErrMap={}
  if(!map) return out
  const entries=Object.entries(map)
  for(let i=0;i<entries.length;i++){
    const [key,list]=entries[i]
    let rel:string|null=null
    if(key===sub) rel=''
    else if(key.startsWith(`${sub}.`)) rel=key.slice(sub.length+1)
    else if(key.startsWith(`${sub}[`)) rel=key.slice(sub.length)
    if(rel!==null){
      for(let j=0;j<list.length;j++) pushErr(out,rel,list[j])
    }
  }
  return out
}

export function errCount(map:ErrMap|undefined):number{
  if(!map) return 0
  const vals=Object.values(map)
  let total=0
  for(let i=0;i<vals.length;i++) total+=vals[i].length
  return total
}

export function normalizeIssuePath(p:string|null|undefined):string|null{
  if(!p) return null
  const s=normalizePath(p.trim()).replace(/^(?:draft\.)?(?:formSchema|nodeConfig)\./,'')
  return s||null
}

export type PathTarget=
  |{kind:'field';index:number;sub:string}
  |{kind:'node';index:number;sub:string}
  |{kind:'fields'}
  |{kind:'nodes'}
  |{kind:'general'}

export function parseTarget(path:string|null|undefined):PathTarget{
  const p=normalizeIssuePath(path)
  if(!p) return {kind:'general'}
  let hit=/^fields\[(\d+)\]\.?(.*)$/.exec(p)
  if(hit) return {kind:'field',index:Number(hit[1]),sub:hit[2]}
  hit=/^nodes\[(\d+)\]\.?(.*)$/.exec(p)
  if(hit) return {kind:'node',index:Number(hit[1]),sub:hit[2]}
  if(/^(fields|formSchema)(\.|$)/.test(p)) return {kind:'fields'}
  if(/^(nodes|nodeConfig)(\.|$)/.test(p)) return {kind:'nodes'}
  return {kind:'general'}
}

export function issuesUnder(issues:ValidationIssue[],kind:'field'|'node',idx:number):ErrMap{
  const out:ErrMap={}
  for(let i=0;i<issues.length;i++){
    const cur=issues[i]
    const hit=parseTarget(cur.path)
    if(hit.kind===kind&&hit.index===idx) pushErr(out,hit.sub,cur.message)
  }
  return out
}

export function fieldKeyProblem(key:string,idx:number,fields:FormField[]):string|null{
  const k=(key??'').trim()
  if(!k) return '请填写字段标识'
  if(!FIELD_KEY_RE.test(k)) return '以字母开头，只含字母、数字、下划线，最长 32 位'
  const low=k.toLowerCase()
  for(let i=0;i<RESERVED_KEYS.length;i++){
    if(RESERVED_KEYS[i].toLowerCase()===low) return `“${k}”是保留字，请换一个标识`
  }
  for(let i=0;i<fields.length;i++){
    if(i!==idx&&(fields[i].key??'').trim().toLowerCase()===low){
      return `与第 ${i+1} 个字段“${fields[i].label||fields[i].key}”的标识重复（不区分大小写）`
    }
  }
  return null
}

export function regexProblem(pat:string|null|undefined):string|null{
  if(!pat) return null
  try{
    new RegExp(pat)
    return null
  }catch(e){
    return `正则表达式无法编译：${e instanceof Error?e.message:String(e)}`
  }
}

export function decimalProblem(v:string|null|undefined,prec:number|undefined):string|null{
  if(v===null||v===undefined||v==='') return null
  if(parseDecimal(v)===null) return '请输入十进制数字，如 0.5'
  if(decimalPlaces(v.trim())>(prec??4)) return `小数位数超过精度设置（${prec??4} 位）`
  return null
}

export function dateTokenProblem(v:string|null|undefined):string|null{
  if(!v) return null
  return resolveDateToken(v)?null:'格式应为 YYYY-MM-DD、TODAY、TODAY+N 或 TODAY-N'
}

export function fieldProblems(field:FormField,idx:number,fields:FormField[]):ErrMap{
  const out:ErrMap={}
  const kerr=fieldKeyProblem(field.key,idx,fields)
  if(kerr) pushErr(out,'key',kerr)
  if(!(field.label??'').trim()) pushErr(out,'label','请填写字段名称')
  const rule=field.rules??{}
  switch(field.type){
    case 'TEXT':
    case 'TEXTAREA':{
      if(rule.minLength!=null&&rule.maxLength!=null&&rule.minLength>rule.maxLength){
        pushErr(out,'rules.minLength','最小长度不能大于最大长度')
      }
      if(field.type==='TEXT'&&!rule.patternPreset){
        const re=regexProblem(rule.pattern)
        if(re) pushErr(out,'rules.pattern',re)
      }
      break
    }
    case 'NUMBER':{
      const cols=['min','max','step'] as const
      for(let i=0;i<cols.length;i++){
        const k=cols[i]
        const msg=decimalProblem(rule[k],rule.precision)
        if(msg) pushErr(out,`rules.${k}`,msg)
      }
      const min=parseDecimal(rule.min)
      const max=parseDecimal(rule.max)
      if(min!==null&&max!==null&&min>max) pushErr(out,'rules.min','最小值不能大于最大值')
      const step=parseDecimal(rule.step)
      if(step!==null&&step<=0n) pushErr(out,'rules.step','步长必须大于 0')
      break
    }
    case 'AMOUNT':
      if(rule.minCents!=null&&rule.maxCents!=null&&rule.minCents>rule.maxCents){
        pushErr(out,'rules.minCents','最小金额不能大于最大金额')
      }
      break
    case 'DATE':{
      const e1=dateTokenProblem(rule.earliest)
      const e2=dateTokenProblem(rule.latest)
      if(e1) pushErr(out,'rules.earliest',e1)
      if(e2) pushErr(out,'rules.latest',e2)
      const a=resolveDateToken(rule.earliest)
      const b=resolveDateToken(rule.latest)
      if(a&&b&&a>b) pushErr(out,'rules.earliest','最早日期不能晚于最晚日期')
      if(rule.notBefore){
        let ref:FormField|undefined
        for(let i=0;i<fields.length;i++) if(fields[i].key===rule.notBefore){ref=fields[i];break}
        if(!ref||ref.type!=='DATE') pushErr(out,'rules.notBefore','引用的日期字段不存在')
        else if(ref===field) pushErr(out,'rules.notBefore','不能引用自身')
      }
      break
    }
    case 'RADIO':{
      const opts=field.options??[]
      if(opts.length<MIN_OPTIONS||opts.length>MAX_OPTIONS){
        pushErr(out,'options',`选项数量应为 ${MIN_OPTIONS}–${MAX_OPTIONS} 项`)
      }
      const seen=new Set<string>()
      for(let i=0;i<opts.length;i++){
        const o=opts[i]
        const v=(o.value??'').trim()
        if(!v||!(o.label??'').trim()) pushErr(out,`options[${i}]`,`第 ${i+1} 项的显示名和值都不能为空`)
        else if((o.value??'')!==v) pushErr(out,`options[${i}]`,`第 ${i+1} 项的选项值不能有首尾空格`)
        else if(seen.has(v)) pushErr(out,`options[${i}]`,`第 ${i+1} 项的值“${v}”重复`)
        seen.add(v)
      }
      break
    }
    default:
      break
  }
  if(field.type!=='AMOUNT'&&field.statAmount) pushErr(out,'statAmount','只有金额字段可以作为统计金额')
  return out
}

function condValErr(val:string|null|undefined,cv:CondVar):string|null{
  if(val===null||val===undefined||val==='') return '请填写比较值'
  switch(cv.kind){
    case 'AMOUNT':
      return /^\d+$/.test(val)?null:'金额格式不正确'
    case 'NUMBER':
      return parseDecimal(val)===null?'请输入数字':null
    case 'DATE':
      return isDateString(val)?null:'请选择日期'
    case 'RADIO':{
      const opts=cv.options??[]
      for(let i=0;i<opts.length;i++) if(opts[i].value===val) return null
      return '选项不存在'
    }
    default:
      return null
  }
}

export function conditionProblems(cond:Condition|null|undefined,vars:CondVar[]):ErrMap{
  const out:ErrMap={}
  if(!cond) return out
  if(!cond.rules?.length){
    pushErr(out,'','请至少添加一条条件，或关闭生效条件')
    return out
  }
  for(let i=0;i<cond.rules.length;i++){
    const rule=cond.rules[i]
    const pos=`rules[${i}]`
    if(!rule.var){pushErr(out,pos,`第 ${i+1} 条：请选择变量`);continue}
    let cv:CondVar|undefined
    for(let j=0;j<vars.length;j++) if(vars[j].key===rule.var){cv=vars[j];break}
    if(!cv){pushErr(out,pos,`第 ${i+1} 条：引用的字段“${rule.var}”不存在或类型不支持`);continue}
    if(!opsFor(cv.kind).includes(rule.op)){pushErr(out,pos,`第 ${i+1} 条：运算符不适用于该变量`);continue}
    if(rule.op==='IN'){
      const vals=rule.values??[]
      if(!vals.length){pushErr(out,pos,`第 ${i+1} 条：请至少填写一个值`);continue}
      for(let j=0;j<vals.length;j++){
        const err=condValErr(vals[j],cv)
        if(err){pushErr(out,pos,`第 ${i+1} 条：${err}`);break}
      }
      continue
    }
    const err=condValErr(rule.value,cv)
    if(err) pushErr(out,pos,`第 ${i+1} 条：${err}`)
  }
  return out
}

export function nodeProblems(node:NodeDef,vars:CondVar[]):ErrMap{
  const out:ErrMap={}
  if(!(node.name??'').trim()) pushErr(out,'name','请填写节点名称')
  const aerr=approverRuleProblem(node.approverRule,node.mode)
  if(aerr) pushErr(out,'approverRule',aerr)
  if(node.fallbackRule){
    // 替代规则后端固定按单人算，不跟着会签/或签走
    const ferr=approverRuleProblem(node.fallbackRule,'SINGLE')
    if(ferr) pushErr(out,'fallbackRule',ferr)
  }
  if(node.timeoutHours!=null&&(!Number.isInteger(node.timeoutHours)||node.timeoutHours<=0)){
    pushErr(out,'timeoutHours','超时时限应为正整数小时')
  }
  const cerr=conditionProblems(node.condition,vars)
  const entries=Object.entries(cerr)
  for(let i=0;i<entries.length;i++){
    const [key,list]=entries[i]
    for(let j=0;j<list.length;j++) pushErr(out,key?`condition.${key}`:'condition',list[j])
  }
  return out
}
