import type { FieldRules, FormField, FormSchema } from './types'
import { isDateString, resolveDateToken, todayShanghai } from './datetime'
import { formatCents } from './money'

export const PATTERN_PRESETS: Record<'MOBILE'|'EMAIL',{regex:RegExp;message:string}>={
  MOBILE:{regex:/^1[3-9]\d{9}$/,message:'请输入正确的手机号'},
  EMAIL:{regex:/^[^\s@]+@[^\s@]+\.[^\s@]+$/,message:'请输入正确的邮箱'},
}

export const DEFAULT_MAX_LENGTH: Record<'TEXT'|'TEXTAREA',number>={TEXT:200,TEXTAREA:2000}

// 放大 10^6 转成 BigInt 算，省得 JS 浮点数整出 0.1+0.2 那种幺蛾子
const SCALE=6

export function parseDecimal(s:string|null|undefined):bigint|null{
  if(s===null||s===undefined) return null
  const hit=/^(-)?(\d+)(?:\.(\d+))?$/.exec(String(s).trim())
  if(!hit) return null
  const frac=hit[3]??''
  if(frac.length>SCALE) return null
  const val=BigInt(hit[2])*10n**BigInt(SCALE)+BigInt(frac.padEnd(SCALE,'0')||'0')
  return hit[1]?-val:val
}

export function decimalPlaces(s:string):number{
  const pos=s.indexOf('.')
  return pos<0?0:s.length-pos-1
}

export function isEmptyValue(v:unknown):boolean{
  if(v===null||v===undefined) return true
  if(typeof v==='string') return v.trim()===''
  if(Array.isArray(v)) return v.length===0
  return false
}

export function defaultValue(field:FormField):unknown{
  return field.type==='ATTACHMENT'?[]:null
}

function count(s:string):number{
  return [...s].length
}

export interface ValidateOptions {
  full:boolean
  prefix?:string
  today?:string
}

export function validateField(
  field:FormField,
  val:unknown,
  vals:Record<string,unknown>,
  schema:FormSchema,
  opts:ValidateOptions,
):string|null{
  const rule:FieldRules=field.rules??{}
  if(isEmptyValue(val)) return opts.full&&field.required?`请填写${field.label}`:null
  switch(field.type){
    case 'TEXT':
    case 'TEXTAREA':{
      if(typeof val!=='string') return `${field.label}格式不正确`
      const len=count(val)
      const cap=DEFAULT_MAX_LENGTH[field.type]
      const max=Math.min(rule.maxLength??cap,cap)
      if(len>max) return `${field.label}不能超过 ${max} 字`
      if(!opts.full) return null
      if(rule.minLength&&len<rule.minLength) return `${field.label}至少 ${rule.minLength} 字`
      if(field.type==='TEXT'){
        if(rule.patternPreset&&PATTERN_PRESETS[rule.patternPreset]){
          const pre=PATTERN_PRESETS[rule.patternPreset]
          if(!pre.regex.test(val.trim())) return rule.patternMessage||pre.message
        }else if(rule.pattern){
          try{
            if(!new RegExp(rule.pattern).test(val)) return rule.patternMessage||`${field.label}格式不正确`
          }catch{
            // 正则真写歪了编译不过就先放行，交给后端拦
          }
        }
      }
      return null
    }
    case 'NUMBER':{
      const raw=String(val).trim()
      const num=parseDecimal(raw)
      if(num===null) return `${field.label}必须是数字`
      const prec=rule.precision??4
      if(decimalPlaces(raw)>prec){
        return prec===0?`${field.label}必须是整数`:`${field.label}最多 ${prec} 位小数`
      }
      if(!opts.full) return null
      const min=parseDecimal(rule.min)
      const max=parseDecimal(rule.max)
      if(min!==null&&num<min) return `${field.label}不能小于 ${rule.min}`
      if(max!==null&&num>max) return `${field.label}不能大于 ${rule.max}`
      const step=parseDecimal(rule.step)
      if(step!==null&&step>0n){
        const base=min??0n
        if((num-base)%step!==0n) return `${field.label}须按 ${rule.step} 递增`
      }
      return null
    }
    case 'AMOUNT':{
      if(typeof val!=='number'||!Number.isSafeInteger(val)||val<0) return `${field.label}金额格式不正确`
      if(!opts.full) return null
      if(rule.minCents!=null&&val<rule.minCents) return `${field.label}不能低于 ¥${formatCents(rule.minCents)}`
      if(rule.maxCents!=null&&val>rule.maxCents) return `${field.label}不能超过 ¥${formatCents(rule.maxCents)}`
      return null
    }
    case 'DATE':{
      if(!isDateString(val)) return `${field.label}日期格式不正确`
      if(!opts.full) return null
      const day=opts.today??todayShanghai()
      const min=resolveDateToken(rule.earliest,day)
      const max=resolveDateToken(rule.latest,day)
      if(min&&val<min) return `${field.label}不能早于 ${min}`
      if(max&&val>max) return `${field.label}不能晚于 ${max}`
      if(rule.notBefore){
        const ref=vals[rule.notBefore]
        if(isDateString(ref)&&val<ref){
          let name=rule.notBefore
          for(let i=0;i<schema.fields.length;i++){
            if(schema.fields[i].key===rule.notBefore){name=schema.fields[i].label;break}
          }
          return `${field.label}不能早于${name}`
        }
      }
      return null
    }
    case 'RADIO':{
      const list=field.options??[]
      let ok=false
      for(let i=0;i<list.length;i++) if(list[i].value===val){ok=true;break}
      return ok?null:`${field.label}的选项无效`
    }
    case 'ATTACHMENT':{
      if(!Array.isArray(val)) return `${field.label}格式不正确`
      const lim=rule.maxCount??10
      if(val.length>lim) return `${field.label}最多 ${lim} 个文件`
      return null
    }
    default:
      return null
  }
}

export function validateFormValues(
  schema:FormSchema,
  vals:Record<string,unknown>,
  opts:ValidateOptions,
):Record<string,string>{
  const pre=opts.prefix??'formValues.'
  const errs:Record<string,string>={}
  for(let i=0;i<schema.fields.length;i++){
    const cur=schema.fields[i]
    const msg=validateField(cur,vals[cur.key],vals,schema,opts)
    if(msg) errs[`${pre}${cur.key}`]=msg
  }
  return errs
}

// 模板升版本后，把新旧版同名同类型的字段尽量抄过来，别让人白填一遍
export function carryOverValues(
  old:FormSchema|null,
  now:FormSchema,
  vals:Record<string,unknown>,
):{values:Record<string,unknown>;dropped:string[]}{
  const map=new Map<string,FormField['type']>()
  const prev=old?.fields??[]
  for(let i=0;i<prev.length;i++) map.set(prev[i].key,prev[i].type)

  const next:Record<string,unknown>={}
  const keep=new Map<string,FormField['type']>()
  for(let i=0;i<now.fields.length;i++){
    const cur=now.fields[i]
    keep.set(cur.key,cur.type)
    next[cur.key]=map.get(cur.key)===cur.type&&cur.key in vals?vals[cur.key]:defaultValue(cur)
  }

  const drop:string[]=[]
  for(let i=0;i<prev.length;i++){
    const cur=prev[i]
    if(keep.get(cur.key)!==cur.type&&!isEmptyValue(vals[cur.key])) drop.push(cur.label)
  }
  return {values:next,dropped:drop}
}
