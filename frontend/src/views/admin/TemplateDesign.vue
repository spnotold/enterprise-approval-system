<script setup lang="ts">
import '@/components/admin/admin.css'
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRouter } from 'vue-router'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { Back, Check, CircleCheck, Delete, EditPen, Promotion } from '@element-plus/icons-vue'
import { api } from '@/lib/api'
import type {
  AppType,
  DraftVersionRequest,
  FieldError,
  TemplateAdminDetail,
  TemplateVersionBrief,
  TemplateVersionDetail,
  ValidationIssue,
} from '@/lib/types'
import { APP_TYPE_LABEL } from '@/lib/labels'
import { fmtDateTime } from '@/lib/datetime'
import { errorText, showError, toApiError } from '@/lib/errors'
import { confirmDialog } from '@/composables/useAction'
import TemplateDesigner from '@/components/TemplateDesigner/index.vue'
import { TPL_CODE_LABEL, clone, parseTarget } from '@/components/TemplateDesigner/utils'

const props=defineProps<{id:number}>()
const router=useRouter()

const detail=ref<TemplateAdminDetail|null>(null)
const loading=ref(false)
const err=ref<string|null>(null)
const edit=ref<DraftVersionRequest|null>(null)
const view=ref<DraftVersionRequest|null>(null)
const snap=ref('')

const saving=ref(false)
const checking=ref(false)
const pushing=ref(false)
const dropping=ref(false)
const making=ref(false)
const busy=computed(()=>saving.value||checking.value||pushing.value||dropping.value||making.value)

const list=ref<ValidationIssue[]>([])
const state=ref<'none'|'passed'|'failed'>('none')
const mark=ref('')
const box=ref<HTMLElement|null>(null)
const ui=ref<InstanceType<typeof TemplateDesigner>|null>(null)

const dirty=computed(()=>!!edit.value&&JSON.stringify(edit.value)!==snap.value)
const stale=computed(()=>state.value!=='none'&&!!edit.value&&JSON.stringify(edit.value)!==mark.value)

const builtin=computed<AppType|null>(()=>{
  const d=detail.value
  if(!d) return null
  const fs=(edit.value??view.value)?.formSchema
  if(fs?.builtin) return fs.builtin
  return d.category==='BUILTIN'?d.bizType:null
})

const vers=computed<TemplateVersionBrief[]>(()=>[...(detail.value?.versions??[])].sort((a,b)=>b.versionNo-a.versionNo))

const STATUS:Record<TemplateVersionBrief['status'],{label:string;type:'warning'|'success'|'info'}>={
  DRAFT:{label:'草稿',type:'warning'},
  PUBLISHED:{label:'当前发布',type:'success'},
  ARCHIVED:{label:'已归档',type:'info'},
}

function copy(v:TemplateVersionDetail):DraftVersionRequest{
  const formSchema=clone(v.formSchema??{fields:[]})
  if(!Array.isArray(formSchema.fields)) formSchema.fields=[]
  const nodeConfig=clone(v.nodeConfig??{nodes:[]})
  if(!Array.isArray(nodeConfig.nodes)) nodeConfig.nodes=[]
  return {formSchema,nodeConfig}
}

function apply(d:TemplateAdminDetail){
  detail.value=d
  edit.value=d.draft?copy(d.draft):null
  view.value=d.published?copy(d.published):null
  snap.value=edit.value?JSON.stringify(edit.value):''
  clear()
}

async function load(){
  loading.value=true
  err.value=null
  try{
    apply(await api.admin.templates.get(props.id))
  }catch(e){
    const res=toApiError(e)
    detail.value=null
    edit.value=null
    view.value=null
    snap.value=''
    err.value=res.code===40401?'模板不存在或无权查看':errorText(res,'加载失败')
  }finally{
    loading.value=false
  }
}

watch(()=>props.id,()=>void load(),{immediate:true})

function setList(items:ValidationIssue[],st:'passed'|'failed'){
  list.value=items
  state.value=st
  mark.value=edit.value?JSON.stringify(edit.value):''
}

function clear(){
  list.value=[]
  state.value='none'
  mark.value=''
}

function toIssues(errs:FieldError[]):ValidationIssue[]{
  const out:ValidationIssue[]=[]
  for(let i=0;i<errs.length;i++){
    const e=errs[i]
    out.push({code:e.rule||'TPL_INVALID',path:e.field||null,message:e.message})
  }
  return out
}

function jump(){
  window.setTimeout(()=>box.value?.scrollIntoView({behavior:'smooth',block:'nearest'}),50)
}

function where(it:ValidationIssue):string{
  const hit=parseTarget(it.path)
  const src=edit.value
  switch(hit.kind){
    case 'field':{
      const f=src?.formSchema.fields[hit.index]
      return `表单字段 ${hit.index+1}${f?`「${f.label||f.key}」`:''}`
    }
    case 'node':{
      const n=src?.nodeConfig.nodes[hit.index]
      return `审批节点 ${hit.index+1}${n?`「${n.name||n.nodeKey}」`:''}`
    }
    case 'fields':
      return '表单字段'
    case 'nodes':
      return '审批节点'
    default:
      return it.code==='TPL_BASIC'?'模板基本信息':'整体'
  }
}

async function locate(it:ValidationIssue){
  const ok=await ui.value?.locate(it.path)
  if(ok) return
  const basic=it.code==='TPL_BASIC'||(!!it.path&&/^(name|code|description|deptIds)/.test(it.path))
  ElMessage.info(
    basic
      ?'该问题涉及模板基本信息（名称、说明、适用部门），请在模板列表中点击“编辑”修改'
      :'该问题针对整个模板，没有具体的定位位置',
  )
}

async function save():Promise<boolean>{
  if(!edit.value) return false
  saving.value=true
  const cur=JSON.stringify(edit.value)
  try{
    const ver=await api.admin.templates.saveDraft(props.id,clone(edit.value))
    if(detail.value) detail.value.draft=ver
    snap.value=cur
    return true
  }catch(e){
    const res=toApiError(e)
    if((res.code===42201||res.code===40000)&&res.errors.length){
      setList(toIssues(res.errors),'failed')
      ElMessage.error(res.message||'草稿内容有误，请修正下列问题')
      jump()
    }else if(res.isConflict){
      const ok=await confirmDialog({
        title:'模板已在别处修改',
        message:`${res.message||'草稿可能已被其他管理员发布或放弃'}。重新加载将获取最新内容，并丢弃本页未保存的修改。`,
        confirmText:'重新加载',
        cancelText:'暂不',
      })
      if(ok) await load()
    }else{
      showError(res)
    }
    return false
  }finally{
    saving.value=false
  }
}

async function saveDraft(){
  if(busy.value) return
  if(await save()) ElMessage.success('草稿已保存')
}

async function check(){
  if(!edit.value||busy.value) return
  checking.value=true
  try{
    // 有改动先顺手把草稿存了，不然服务端校验的是旧内容
    if(dirty.value&&!(await save())) return
    const res=await api.admin.templates.validate(props.id)
    setList(res??[],res?.length?'failed':'passed')
    if(res?.length){
      ElMessage.warning(`发现 ${res.length} 个问题，点击问题可定位到对应字段或节点`)
      jump()
    }else{
      ElMessage.success('校验通过，可以发布')
    }
  }catch(e){
    showError(e)
  }finally{
    checking.value=false
  }
}

const show=ref(false)
const pref=ref<FormInstance>()
const pform=reactive({changeNote:''})
const prules:FormRules<typeof pform>={
  changeNote:[
    {
      trigger:'blur',
      validator:(_r,v:string,cb)=>{
        const n=[...(v??'').trim()].length
        if(n<2) cb(new Error('请填写变更说明（至少 2 个字）'))
        else if(n>500) cb(new Error('不能超过 500 字'))
        else cb()
      },
    },
  ],
}

function openPub(){
  if(busy.value) return
  pform.changeNote=''
  show.value=true
  pref.value?.clearValidate()
}

async function publish(){
  const ok=await pref.value?.validate().catch(()=>false)
  if(!ok) return
  pushing.value=true
  try{
    if(dirty.value&&!(await save())){
      show.value=false
      return
    }
    const res=await api.admin.templates.publish(props.id,{changeNote:pform.changeNote.trim()})
    show.value=false
    ElMessage.success(`已发布 v${res.currentVersionNo??''}，新申请将使用新版本`)
    snap.value=edit.value?JSON.stringify(edit.value):''
    await load()
  }catch(e){
    const res=toApiError(e)
    if(res.code===42201&&res.errors.length){
      show.value=false
      setList(toIssues(res.errors),'failed')
      ElMessage.error('发布前校验未通过，请修正下列问题后再发布')
      jump()
    }else{
      showError(res)
    }
  }finally{
    pushing.value=false
  }
}

async function makeDraft(){
  if(busy.value) return
  making.value=true
  try{
    await api.admin.templates.createDraft(props.id)
    ElMessage.success('已复制当前发布版本生成草稿')
    await load()
  }catch(e){
    showError(e)
  }finally{
    making.value=false
  }
}

async function drop(){
  if(busy.value||!detail.value) return
  const ok=await confirmDialog({
    title:'放弃草稿',
    message:detail.value.published
      ?'放弃后草稿中的全部修改将丢失，模板继续使用当前发布版本。确定放弃吗？'
      :'该模板尚未发布过，放弃后草稿内容将全部丢失。确定放弃吗？',
    danger:true,
    confirmText:'放弃草稿',
  })
  if(!ok) return
  dropping.value=true
  try{
    await api.admin.templates.discardDraft(props.id)
    snap.value=edit.value?JSON.stringify(edit.value):''
    ElMessage.success('草稿已放弃')
    await load()
  }catch(e){
    showError(e)
  }finally{
    dropping.value=false
  }
}

// 没保存就想关页或者跳路由，弹个框确认一下
function leave():Promise<boolean>|boolean{
  if(!dirty.value) return true
  return confirmDialog({
    title:'提示',
    message:'设计器中有未保存的修改，确定离开吗？',
    confirmText:'离开',
    cancelText:'留在此页',
  })
}

onBeforeRouteLeave(()=>leave())
onBeforeRouteUpdate((to,from)=>(to.params.id===from.params.id?true:leave()))

function beforeUnload(e:BeforeUnloadEvent){
  if(dirty.value){
    e.preventDefault()
    e.returnValue=''
  }
}
onMounted(()=>window.addEventListener('beforeunload',beforeUnload))
onBeforeUnmount(()=>window.removeEventListener('beforeunload',beforeUnload))
</script>

<template>
  <div class="page admin-page">
    <header class="sheet-head">
      <div class="head-main">
        <el-button link :icon="Back" @click="router.push('/admin/templates')">模板列表</el-button>
        <h2 class="sheet-title">{{ detail?.name ?? '流程设计' }}</h2>
        <template v-if="detail">
          <el-tag size="small" effect="plain" :type="detail.category === 'BUILTIN' ? 'warning' : 'primary'">
            {{ detail.category === 'BUILTIN' ? '内置' : '自定义' }}
          </el-tag>
          <el-tag v-if="!detail.enabled" size="small" type="info">已停用</el-tag>
        </template>
      </div>
      <div v-if="detail" class="head-actions">
        <template v-if="edit">
          <span v-if="dirty" class="text-warning small">有未保存的修改</span>
          <el-button type="danger" plain :icon="Delete" :loading="dropping" :disabled="busy" @click="drop">
            放弃草稿
          </el-button>
          <el-button :icon="Check" :loading="saving && !checking && !pushing" :disabled="busy" @click="saveDraft">
            保存草稿
          </el-button>
          <el-button :icon="CircleCheck" :loading="checking" :disabled="busy" @click="check">校验</el-button>
          <el-button type="primary" :icon="Promotion" :disabled="busy" @click="openPub">发布</el-button>
        </template>
        <el-button
          v-else
          type="primary"
          :icon="EditPen"
          :loading="making"
          :disabled="busy"
          @click="makeDraft"
        >
          编辑（生成草稿）
        </el-button>
      </div>
    </header>

    <el-skeleton v-if="loading && !detail" :rows="8" animated />

    <el-result v-else-if="err" icon="error" :title="err">
      <template #extra>
        <el-button @click="load">重试</el-button>
        <el-button @click="router.push('/admin/templates')">返回列表</el-button>
      </template>
    </el-result>

    <template v-else-if="detail">
      <div class="meta muted small">
        <span>业务类型：{{ APP_TYPE_LABEL[detail.bizType] ?? detail.bizType }}</span>
        <span>适用部门：{{ detail.deptNames.length ? detail.deptNames.join('、') : '全部部门' }}</span>
        <span>当前发布：{{ detail.currentVersionNo ? `v${detail.currentVersionNo}` : '尚未发布' }}</span>
        <span v-if="detail.draft">编辑中：v{{ detail.draft.versionNo }} 草稿</span>
        <span>已使用 {{ detail.usageCount }} 次</span>
      </div>

      <p v-if="!edit && detail.published" class="page-note">
        当前显示已发布版本 v{{ detail.published.versionNo }}（只读）。生成草稿可修改，校验通过后发布为新版本；已提交的申请不受影响。
      </p>
      <div v-else-if="edit" class="page-note page-note--warn">
        正在编辑 v{{ detail.draft?.versionNo ?? '' }} 草稿。保存草稿不影响员工使用；发布后新申请使用新版本，原发布版本归档，已提交的申请仍按提交时的快照审批。
      </div>

      <div v-if="state !== 'none'" ref="box">
        <el-alert
          v-if="state === 'passed'"
          type="success"
          show-icon
          :closable="true"
          title="校验通过，可以发布"
          :description="stale ? '设计已在校验后修改，发布时将重新校验。' : '所有发布前检查均已通过。'"
          @close="clear"
        />
        <el-card v-else class="issue-card">
          <template #header>
            <div class="issue-head">
              <span class="text-danger">发现 {{ list.length }} 个问题，点击可定位到对应字段或节点</span>
              <span v-if="stale" class="muted small">设计已在校验后修改，结果可能已过期，请重新校验</span>
              <span class="flex-1" />
              <el-button link @click="clear">关闭</el-button>
            </div>
          </template>
          <ul class="issue-list">
            <li
              v-for="(it, k) in list"
              :key="k"
              class="issue-item"
              role="button"
              tabindex="0"
              @click="locate(it)"
              @keydown.enter="locate(it)"
              @keydown.space.prevent="locate(it)"
            >
              <el-tooltip :content="TPL_CODE_LABEL[it.code] ?? it.code" placement="top">
                <el-tag type="danger" size="small" effect="plain" class="code-tag">{{ it.code }}</el-tag>
              </el-tooltip>
              <span class="issue-msg">{{ it.message }}</span>
              <span class="muted small issue-where">
                {{ where(it) }}<template v-if="it.path"> {{ it.path }}</template>
              </span>
            </li>
          </ul>
        </el-card>
      </div>

      <div v-loading="loading" class="designer-wrap">
        <TemplateDesigner
          v-if="edit"
          ref="ui"
          :key="`draft-${detail.draft?.id ?? 0}`"
          v-model:form-schema="edit.formSchema"
          v-model:node-config="edit.nodeConfig"
          :builtin="builtin"
          :issues="list"
        />
        <TemplateDesigner
          v-else-if="view"
          ref="ui"
          :key="`published-${detail.published?.id ?? 0}`"
          v-model:form-schema="view.formSchema"
          v-model:node-config="view.nodeConfig"
          readonly
          :builtin="builtin"
        />
        <el-empty v-else description="该模板还没有任何版本">
          <el-button type="primary" :loading="making" @click="makeDraft">编辑（生成草稿）</el-button>
        </el-empty>
      </div>

      <el-card class="versions-card">
        <template #header>
          <span class="section-head">版本历史</span>
          <span class="muted small">每个模板同一时刻至多一个草稿；已发布、已归档版本不可修改</span>
        </template>
        <el-table :data="vers" size="small" empty-text="暂无版本" class="eas-row-table">
          <el-table-column label="版本" width="80">
            <template #default="{ row }">v{{ row.versionNo }}</template>
          </el-table-column>
          <el-table-column label="状态" width="100">
            <template #default="{ row }">
              <el-tag class="admin-status" size="small" :type="STATUS[row.status as TemplateVersionBrief['status']]?.type ?? 'info'">
                {{ STATUS[row.status as TemplateVersionBrief['status']]?.label ?? row.status }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="变更说明" min-width="220" show-overflow-tooltip>
            <template #default="{ row }">{{ row.changeNote || '—' }}</template>
          </el-table-column>
          <el-table-column label="发布时间" width="150">
            <template #default="{ row }">{{ fmtDateTime(row.publishedAt) }}</template>
          </el-table-column>
          <el-table-column label="发布人" width="120">
            <template #default="{ row }">{{ row.publishedByName || '—' }}</template>
          </el-table-column>
          <el-table-column label="创建时间" width="150">
            <template #default="{ row }">{{ fmtDateTime(row.createdAt) }}</template>
          </el-table-column>
        </el-table>
      </el-card>
    </template>

    <el-dialog
      v-model="show"
      title="发布新版本"
      width="min(520px, 92vw)"
      :close-on-click-modal="false"
      append-to-body
    >
      <p class="muted small publish-note">
        发布后新申请使用新版本<template v-if="detail?.draft"> v{{ detail.draft.versionNo }}</template>，原发布版本归档；已提交的申请仍按提交时的快照审批。发布前会再次完整校验。
      </p>
      <el-form ref="pref" :model="pform" :rules="prules" label-position="top" @submit.prevent>
        <el-form-item label="变更说明" prop="changeNote" required>
          <el-input
            v-model="pform.changeNote"
            type="textarea"
            :rows="4"
            maxlength="500"
            show-word-limit
            placeholder="如：报销金额 ≥ 1 万元时增加企业负责人审批（将写入审计日志）"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="show = false">取消</el-button>
        <el-button type="primary" :loading="pushing" @click="publish">发布</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.head-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
  min-width: 0;
}
.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 20px;
  margin: 12px 0 0;
  padding-top: 12px;
  border-top: 2px dashed var(--eas-rule);
  color: var(--eas-ink-2);
}
.designer-wrap {
  min-height: 200px;
}
.versions-card {
  margin-top: 16px;
}
.issue-card :deep(.el-card__header) {
  padding: 10px 16px;
}
.issue-card :deep(.el-card__body) {
  padding: 4px 8px 8px;
}
.issue-card :deep(.el-card__header) {
  border-bottom: 2px dashed var(--eas-rule);
}
.issue-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.issue-list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 260px;
  overflow: auto;
}
.issue-item {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 10px;
  padding: 6px 8px 6px 12px;
  border-left: 3px solid var(--eas-danger);
  border-radius: var(--eas-radius-control);
  cursor: pointer;
  outline: none;
}
.issue-item:hover,
.issue-item:focus-visible {
  background: var(--eas-danger-tint);
}
.issue-item:focus-visible {
  outline: 2px solid var(--eas-ink);
  outline-offset: 2px;
}
.code-tag {
  flex: none;
}
.issue-msg {
  flex: 1;
  min-width: 200px;
  word-break: break-word;
}
.issue-where {
  word-break: break-all;
}
.section-head {
  font-family: var(--eas-font-display);
  font-size: var(--eas-fs-20);
  font-weight: 600;
  letter-spacing: var(--eas-display-tracking);
  color: var(--eas-ink);
  margin-right: 12px;
}
.publish-note {
  margin: 0 0 12px;
  line-height: 1.6;
}
</style>
