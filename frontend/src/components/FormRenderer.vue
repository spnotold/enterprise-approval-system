<script setup lang="ts">
import type { AttachmentMeta, FormField, FormSchema } from '@/lib/types'
import { DEFAULT_MAX_LENGTH } from '@/lib/formSchema'
import { resolveDateToken, todayShanghai } from '@/lib/datetime'
import AmountInput from './AmountInput.vue'
import MoneyText from './MoneyText.vue'
import AttachmentUploader from './AttachmentUploader.vue'

const vals=defineModel<Record<string,unknown>>({required:true})
const files=defineModel<Record<string,AttachmentMeta[]>>('attachments',{default:()=>({})})

const props=withDefaults(
  defineProps<{
    schema:FormSchema
    readonly?:boolean
    error?:(path:string)=>string|undefined
    prefix?:string
    showAttachments?:boolean
    labelWidth?:string
  }>(),
  {readonly:false,error:()=>undefined,prefix:'formValues.',showAttachments:true,labelWidth:'120px'},
)

function err(f:FormField):string{
  return props.error(`${props.prefix}${f.key}`)??props.error(f.key)??''
}

function set(key:string,v:unknown){
  vals.value={...vals.value,[key]:v}
}

function str(key:string):string{
  const v=vals.value[key]
  return typeof v==='string'?v:v==null?'':String(v)
}

function cents(key:string):number|null{
  const v=vals.value[key]
  return typeof v==='number'?v:null
}

function num(key:string):number|undefined{
  const v=vals.value[key]
  if(v===null||v===undefined||v==='') return undefined
  const n=Number(v)
  return Number.isFinite(n)?n:undefined
}

function onNum(f:FormField,v:number|null|undefined){
  if(v===null||v===undefined||Number.isNaN(v)){
    set(f.key,null)
    return
  }
  const prec=f.rules?.precision
  // 没设精度就最多留 4 位，顺便把尾巴上多余的 0 去掉
  set(f.key,prec===undefined?String(Number(v.toFixed(4))):v.toFixed(prec))
}

function pad(n:number){
  return String(n).padStart(2,'0')
}

function badDate(f:FormField){
  const day=todayShanghai()
  const min=resolveDateToken(f.rules?.earliest,day)
  const max=resolveDateToken(f.rules?.latest,day)
  if(!min&&!max) return undefined
  return (d:Date)=>{
    const s=`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`
    return (!!min&&s<min)||(!!max&&s>max)
  }
}

function radio(f:FormField):string{
  const v=vals.value[f.key]
  if(v===null||v===undefined||v==='') return '—'
  const opts=f.options??[]
  for(let i=0;i<opts.length;i++) if(opts[i].value===v) return opts[i].label
  return String(v)
}

function metas(key:string):AttachmentMeta[]{
  return files.value[key]??[]
}

function onFiles(key:string,list:AttachmentMeta[]){
  files.value={...files.value,[key]:list}
  const ids:number[]=[]
  for(let i=0;i<list.length;i++) ids.push(list[i].id)
  set(key,ids)
}

function cnt(key:string):number{
  const v=vals.value[key]
  return Array.isArray(v)?v.length:metas(key).length
}

// 多行文本和附件比较占地方，单独撑满一整行，其他的两列排
function wide(f:FormField):boolean{
  return f.type==='TEXTAREA'||f.type==='ATTACHMENT'
}

function cap(f:FormField):number{
  const t=f.type==='TEXTAREA'?'TEXTAREA':'TEXT'
  return Math.min(f.rules?.maxLength??DEFAULT_MAX_LENGTH[t],DEFAULT_MAX_LENGTH[t])
}
</script>

<template>
  <el-form class="form-renderer" :class="{ 'form-renderer--edit': !readonly }" :label-position="readonly ? 'right' : 'top'" :label-width="readonly ? labelWidth : undefined" @submit.prevent>
    <el-empty v-if="schema.fields.length === 0" :image-size="60" description="该模板没有表单字段" class="field--wide" />
    <el-form-item
      v-for="f in schema.fields"
      :key="f.key"
      :class="{ 'field--wide': wide(f) }"
      :label="f.label"
      :required="!readonly && !!f.required"
      :error="readonly ? '' : err(f)"
      :data-field="`${prefix}${f.key}`"
    >
      <template v-if="readonly">
        <span v-if="f.type === 'TEXT' || f.type === 'TEXTAREA'" class="pre-wrap">{{ str(f.key) || '—' }}</span>
        <span v-else-if="f.type === 'NUMBER' || f.type === 'DATE'">{{ str(f.key) || '—' }}</span>
        <MoneyText v-else-if="f.type === 'AMOUNT'" :cents="cents(f.key)" />
        <span v-else-if="f.type === 'RADIO'">{{ radio(f) }}</span>
        <template v-else-if="f.type === 'ATTACHMENT'">
          <AttachmentUploader v-if="showAttachments" :model-value="metas(f.key)" ref-type="CUSTOM_FIELD" readonly />
          <span v-else class="muted small">{{ cnt(f.key) }} 个附件（无权查看）</span>
        </template>
      </template>

      <template v-else>
        <div class="field-body">
          <el-input
            v-if="f.type === 'TEXT'"
            :model-value="str(f.key)"
            :maxlength="cap(f)"
            :placeholder="f.placeholder ?? ''"
            @update:model-value="set(f.key, $event === '' ? null : $event)"
          />
          <el-input
            v-else-if="f.type === 'TEXTAREA'"
            :model-value="str(f.key)"
            type="textarea"
            :rows="4"
            :maxlength="cap(f)"
            show-word-limit
            :placeholder="f.placeholder ?? ''"
            @update:model-value="set(f.key, $event === '' ? null : $event)"
          />
          <el-input-number
            v-else-if="f.type === 'NUMBER'"
            :model-value="num(f.key)"
            :precision="f.rules?.precision"
            :step="f.rules?.step ? Number(f.rules.step) : 1"
            controls-position="right"
            :value-on-clear="null"
            :placeholder="f.placeholder ?? ''"
            @update:model-value="onNum(f, $event)"
          />
          <AmountInput
            v-else-if="f.type === 'AMOUNT'"
            :cents="cents(f.key)"
            @update:cents="set(f.key, $event)"
          />
          <el-date-picker
            v-else-if="f.type === 'DATE'"
            :model-value="str(f.key) || null"
            type="date"
            value-format="YYYY-MM-DD"
            :disabled-date="badDate(f)"
            :placeholder="f.placeholder ?? '选择日期'"
            @update:model-value="set(f.key, $event || null)"
          />
          <el-radio-group
            v-else-if="f.type === 'RADIO'"
            :model-value="str(f.key)"
            @update:model-value="set(f.key, $event === '' ? null : $event)"
          >
            <el-radio v-for="o in f.options ?? []" :key="o.value" :value="o.value">{{ o.label }}</el-radio>
          </el-radio-group>
          <AttachmentUploader
            v-else-if="f.type === 'ATTACHMENT'"
            :model-value="metas(f.key)"
            ref-type="CUSTOM_FIELD"
            :max-count="f.rules?.maxCount ?? 10"
            :allowed-types="f.rules?.allowedTypes?.length ? f.rules.allowedTypes : undefined"
            :max-size-mb="Math.min(f.rules?.maxSizeMb ?? 10, 10)"
            @update:model-value="onFiles(f.key, $event)"
          />
          <div v-if="f.help" class="help">{{ f.help }}</div>
        </div>
      </template>
    </el-form-item>
  </el-form>
</template>

<style scoped>
.form-renderer--edit {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px var(--eas-gap);
  align-items: start;
}
.form-renderer--edit :deep(.el-form-item) {
  display: block;
  margin-bottom: 0;
  min-width: 0;
}
.form-renderer--edit .field--wide {
  grid-column: 1 / -1;
}
.form-renderer--edit :deep(.el-form-item__label) {
  margin-bottom: 8px;
  padding: 0;
  font-size: var(--eas-fs-sm);
  line-height: 1.5;
}
.form-renderer :deep(.el-form-item__content) {
  font-size: var(--eas-fs-sm);
  line-height: var(--eas-lh-body);
  overflow-wrap: anywhere;
}
.form-renderer :deep(.el-form-item__error) {
  position: static;
  width: 100%;
  padding-top: 4px;
  font-size: var(--eas-fs-xs);
  line-height: 1.4;
  color: var(--eas-danger);
}
.form-renderer :deep(.el-empty) {
  padding: var(--eas-gap) 0;
}
.field-body {
  width: 100%;
}
.field-body :deep(.el-input-number),
.field-body :deep(.amount-input),
.field-body :deep(.el-date-editor.el-input),
.field-body :deep(.el-date-editor.el-input__wrapper) {
  --el-date-editor-width: 100%;
  width: 100%;
}
.form-renderer :deep(.el-radio-group) {
  gap: 8px 20px;
}
.form-renderer :deep(.el-radio) {
  margin-right: 0;
}
.form-renderer :deep(.el-radio__original:focus-visible + .el-radio__inner) {
  outline: 2px solid var(--eas-ink);
  outline-offset: 2px;
}
.help {
  margin-top: 4px;
  font-size: var(--eas-fs-xs);
  line-height: 1.5;
  color: var(--eas-ink-3);
}
@media (max-width: 768px) {
  .form-renderer--edit { grid-template-columns: minmax(0, 1fr); }
  .form-renderer:not(.form-renderer--edit) :deep(.el-form-item) { flex-direction: column; }
  .form-renderer:not(.form-renderer--edit) :deep(.el-form-item__label) { justify-content: flex-start; width: auto !important; }
}
</style>
