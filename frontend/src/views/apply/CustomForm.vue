<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import { api } from '@/lib/api'
import type { AttachmentMeta, CustomSaveRequest, FormSchema } from '@/lib/types'
import { useDraftForm } from '@/composables/useDraftForm'
import { provideUploadTracker } from '@/lib/fileView'
import { trimOrNull } from '@/lib/formModels'
import { carryOverValues, defaultValue, validateFormValues } from '@/lib/formSchema'
import { errorText } from '@/lib/errors'
import FormShell from './FormShell.vue'
import FormRenderer from '@/components/FormRenderer.vue'

const props=defineProps<{templateId?:number;id?:number}>()

interface CustomModel {
  title:string|null
  formValues:Record<string,unknown>
  attachments:Record<string,AttachmentMeta[]>
  templateVersionId:number|null
}

const schema=shallowRef<FormSchema|null>(null)
const title=ref('自定义申请')
const desc=ref<string|null>(null)
const tid=ref<number|null>(props.templateId??null)
const ver=ref<number|null>(null)
const stale=ref(false)
const err=ref<string|null>(null)
const busy=ref(false)

const len=(s:string|null|undefined)=>[...(s??'').trim()].length

function init():CustomModel{
  return {title:null,formValues:{},attachments:{},templateVersionId:null}
}

function pack(m:CustomModel):Omit<CustomSaveRequest,'version'>{
  return {
    templateId:tid.value??undefined,
    templateVersionId:m.templateVersionId,
    title:trimOrNull(m.title),
    formValues:m.formValues,
  }
}

function check(m:CustomModel,full:boolean):Record<string,string>{
  const res:Record<string,string>={}
  if(len(m.title)>100) res.title='标题不能超过 100 字'
  if(full&&!len(m.title)) res.title='请填写标题'
  if(schema.value) Object.assign(res,validateFormValues(schema.value,m.formValues,{full}))
  return res
}

const LABELS=computed<Record<string,string>>(()=>{
  const map:Record<string,string>={title:'标题',formValues:'表单'}
  const list=schema.value?.fields??[]
  for(let i=0;i<list.length;i++) map[list[i].key]=list[i].label
  return map
})

const draft=useDraftForm<CustomModel>({
  typePath:'custom',
  initialId:props.id??null,
  idInQuery:props.id==null,
  emptyModel:init,
  fromDetail:(d)=>{
    const cur=d.custom
    if(!cur) return init()
    schema.value=cur.formSchema
    tid.value=cur.templateId
    ver.value=cur.versionNo
    stale.value=cur.outdated
    title.value=d.templateName
    return {
      title:d.title,
      formValues:{...cur.formValues},
      attachments:{...(cur.attachments??{})},
      templateVersionId:cur.templateVersionId,
    }
  },
  toBody:pack,
  validateLight:(m)=>check(m,false),
  validateFull:(m)=>check(m,true),
  mapErrorPath:(p)=>{
    const list=schema.value?.fields??[]
    for(let i=0;i<list.length;i++) if(list[i].key===p) return `formValues.${p}`
    return p
  },
  onSubmitError:(e)=>{
    // 40906 说明草稿拿的是老版本模板，等这轮提交收尾后弹提示重拉新版
    if(e.code!==40906) return false
    window.setTimeout(()=>void sync(true),0)
    return true
  },
})

const {model,fe}=draft
const uploading=provideUploadTracker()

async function load(){
  if(tid.value==null){
    err.value='缺少模板参数'
    return
  }
  try{
    const tpl=await api.templates.current(tid.value)
    schema.value=tpl.formSchema
    title.value=tpl.name
    desc.value=tpl.description
    ver.value=tpl.versionNo
    const vals:Record<string,unknown>={}
    for(let i=0;i<tpl.formSchema.fields.length;i++){
      const cur=tpl.formSchema.fields[i]
      vals[cur.key]=defaultValue(cur)
    }
    model.value={title:null,formValues:vals,attachments:{},templateVersionId:tpl.versionId}
    draft.markClean()
  }catch(e){
    err.value=errorText(e,'模板不存在或已停用')
  }
}

// 拉最新模板重新渲染，附件和字段值能留的都留着
async function sync(submit:boolean){
  if(tid.value==null) return
  busy.value=true
  let drop:string[]=[]
  let next:number|null=null
  try{
    const tpl=await api.templates.current(tid.value)
    const res=carryOverValues(schema.value,tpl.formSchema,model.value.formValues)
    drop=res.dropped
    const files:Record<string,AttachmentMeta[]>={}
    for(let i=0;i<tpl.formSchema.fields.length;i++){
      const cur=tpl.formSchema.fields[i]
      if(cur.type==='ATTACHMENT'&&Array.isArray(res.values[cur.key])&&model.value.attachments[cur.key]){
        files[cur.key]=model.value.attachments[cur.key]
      }
    }
    schema.value=tpl.formSchema
    ver.value=tpl.versionNo
    title.value=tpl.name
    desc.value=tpl.description
    stale.value=false
    model.value={...model.value,formValues:res.values,attachments:files,templateVersionId:tpl.versionId}
    next=tpl.versionNo
  }catch(e){
    await ElMessageBox.alert(errorText(e,'模板不存在或已停用'),'无法获取最新模板',{type:'error'}).catch(()=>undefined)
    return
  }finally{
    busy.value=false
  }
  fe.clear()
  const tip=drop.length?`以下字段类型或标识已变化，需要重新填写：${drop.join('、')}。`:''
  try{
    await ElMessageBox.confirm(
      `模板已更新为 v${next}，表单已按新版本重新渲染，同名同类型字段的值已保留。${tip}请确认内容无误。`,
      '模板已更新',
      {
        type:'warning',
        confirmButtonText:submit?'确认并提交':'确认',
        cancelButtonText:'先检查一下',
      },
    )
  }catch{
    return
  }
  if(submit) await draft.submit()
  else await draft.saveDraft()
}

watch(
  ()=>draft.id.value,
  (now,old)=>{
    if(now==null&&old!=null) void load()
  },
)

onMounted(async()=>{
  if(draft.id.value!=null) await draft.load()
  else await load()
})

const fail=computed(()=>draft.loadError.value??err.value)
</script>

<template>
  <FormShell
    :title="title"
    :description="desc"
    :app-no="draft.appNo.value"
    :loading="draft.loading.value || (!schema && !fail)"
    :load-error="fail"
    :dirty="draft.dirty.value"
    :saving="draft.saving.value"
    :submitting="draft.submitting.value"
    :deleting="draft.deleting.value"
    :uploading="uploading"
    :can-delete="draft.id.value != null"
    :errors="fe.summary.value"
    :labels="LABELS"
    @save="draft.saveDraft"
    @submit="draft.submit"
    @delete="draft.removeDraft"
  >
    <template #header-extra>
      <span v-if="ver" class="version">模板版本 v{{ ver }}</span>
    </template>
    <el-alert v-if="stale" type="warning" :closable="false" show-icon title="该草稿按旧版本模板填写，模板已更新">
      <div class="outdated">
        提交前需要按最新版本重新渲染表单（同名同类型字段的值会保留）。
        <el-button size="small" type="warning" :loading="busy" @click="sync(false)">按最新版本重新填写</el-button>
      </div>
    </el-alert>
    <section v-if="schema" class="sheet-section">
      <h3 class="section-title"><i class="ink-glyph ink-glyph--stack" aria-hidden="true" />申请信息</h3>
      <el-form label-position="top" class="title-form" @submit.prevent>
        <el-form-item label="标题" required :error="fe.get('title')">
          <el-input v-model="model.title" maxlength="100" show-word-limit placeholder="简要说明本次申请" />
        </el-form-item>
      </el-form>
      <FormRenderer
        v-model="model.formValues"
        v-model:attachments="model.attachments"
        :schema="schema"
        :error="fe.get"
      />
    </section>
  </FormShell>
</template>

<style scoped>
.title-form { margin-bottom: 20px; }
.version {
  font-size: var(--eas-fs-xs);
  color: var(--eas-ink-3);
  font-variant-numeric: tabular-nums;
}
.outdated {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
</style>
