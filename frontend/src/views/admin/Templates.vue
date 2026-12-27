<script setup lang="ts">
import '@/components/admin/admin.css'
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { Plus, Refresh, Search } from '@element-plus/icons-vue'
import { api } from '@/lib/api'
import type { TemplateAdminDetail, TemplateAdminItem } from '@/lib/types'
import { APP_TYPE_LABEL } from '@/lib/labels'
import { fmtDateTime } from '@/lib/datetime'
import { showError, toApiError } from '@/lib/errors'
import { promptReason } from '@/lib/prompt'
import { useDictStore } from '@/stores/dict'
import ListEmpty from '@/components/ListEmpty.vue'

const router=useRouter()
const dict=useDictStore()

const list=ref<TemplateAdminItem[]>([])
const loading=ref(false)
const ready=ref(false)
const key=ref('')
const cat=ref<''|'BUILTIN'|'CUSTOM'>('')
const tid=ref<number|null>(null)

const rows=computed(()=>{
  const kw=key.value.trim().toLowerCase()
  const out:TemplateAdminItem[]=[]
  for(let i=0;i<list.value.length;i++){
    const cur=list.value[i]
    if(cat.value&&cur.category!==cat.value) continue
    if(kw&&!cur.name.toLowerCase().includes(kw)&&!cur.code.toLowerCase().includes(kw)) continue
    out.push(cur)
  }
  return out
})
const filtered=computed(()=>!!key.value.trim()||!!cat.value)

function reset(){
  key.value=''
  cat.value=''
}

async function load(){
  loading.value=true
  try{
    list.value=await api.admin.templates.list()
    ready.value=true
  }catch(e){
    showError(e,'加载模板失败')
  }finally{
    loading.value=false
  }
}

onMounted(()=>{
  void load()
  dict.loadDepartments().catch(()=>undefined)
})

function url(id:number){
  return `/admin/templates/${id}/design`
}

function patch(d:TemplateAdminDetail){
  let idx=-1
  for(let i=0;i<list.value.length;i++){
    if(list.value[i].id===d.id){idx=i;break}
  }
  if(idx<0) return
  const {versions:_v,published:_p,draft:_d,...item}=d
  list.value[idx]={...list.value[idx],...item}
}

async function toggle(row:TemplateAdminItem):Promise<boolean>{
  if(tid.value!==null) return false
  const off=row.enabled
  const msg=await promptReason(
    off
      ?{
          title:`停用模板“${row.name}”`,
          message:'停用后员工不能新建，已有草稿提交时被拒绝，审批中的申请不受影响。请填写停用原因（将写入审计日志）。',
          confirmText:'停用',
          danger:true,
        }
      :{
          title:`启用模板“${row.name}”`,
          message:'启用后适用部门的员工可以使用该模板发起申请。请填写原因（将写入审计日志）。',
          confirmText:'启用',
        },
  )
  if(msg===null) return false
  tid.value=row.id
  try{
    const res=off
      ?await api.admin.templates.disable(row.id,{reason:msg})
      :await api.admin.templates.enable(row.id,{reason:msg})
    patch(res)
    ElMessage.success(off?'模板已停用':'模板已启用')
  }catch(e){
    showError(e)
  }finally{
    tid.value=null
  }
  // 开关状态听接口返回的，这里直接拦住组件自己切
  return false
}

const CODE=/^[A-Z][A-Z0-9_]{1,31}$/

const dlg=reactive({
  show:false,
  mode:'create' as 'create'|'edit',
  id:null as number|null,
  builtin:false,
  saving:false,
})
const fref=ref<FormInstance>()
const form=reactive({code:'',name:'',description:'',deptIds:[] as number[]})
const errs=reactive<Record<string,string>>({})

const len=(v:unknown)=>[...String(v??'').trim()].length

const rules:FormRules<typeof form>={
  code:[
    {required:true,message:'请填写模板编码',trigger:'blur'},
    {pattern:CODE,message:'大写字母开头，只含大写字母、数字、下划线，2–32 位',trigger:'blur'},
  ],
  name:[
    {
      trigger:'blur',
      validator:(_r,v:string,cb)=>{
        const n=len(v)
        if(n===0) cb(new Error('请填写模板名称'))
        else if(n<2||n>50) cb(new Error('名称为 2–50 个字'))
        else cb()
      },
    },
  ],
  description:[
    {
      trigger:'blur',
      validator:(_r,v:string,cb)=>(len(v)>200?cb(new Error('说明不超过 200 字')):cb()),
    },
  ],
}

function clear(){
  const keys=Object.keys(errs)
  for(let i=0;i<keys.length;i++) delete errs[keys[i]]
}

function openNew(){
  dlg.mode='create'
  dlg.id=null
  dlg.builtin=false
  Object.assign(form,{code:'',name:'',description:'',deptIds:[]})
  clear()
  dlg.show=true
  fref.value?.clearValidate()
}

function openEdit(row:TemplateAdminItem){
  dlg.mode='edit'
  dlg.id=row.id
  dlg.builtin=row.category==='BUILTIN'
  Object.assign(form,{
    code:row.code,
    name:row.name,
    description:row.description??'',
    deptIds:[...row.deptIds],
  })
  clear()
  dlg.show=true
  fref.value?.clearValidate()
}

async function submit(){
  clear()
  const ok=await fref.value?.validate().catch(()=>false)
  if(!ok) return
  dlg.saving=true
  const name=form.name.trim()
  const desc=form.description.trim()||null
  try{
    if(dlg.mode==='create'){
      const res=await api.admin.templates.create({
        code:form.code.trim(),
        name,
        description:desc,
        deptIds:form.deptIds,
      })
      dlg.show=false
      ElMessage.success('模板已创建，请设计表单和审批流程')
      await router.push(url(res.id))
    }else if(dlg.id!=null){
      const res=await api.admin.templates.update(dlg.id,{name,description:desc,deptIds:form.deptIds})
      patch(res)
      dlg.show=false
      ElMessage.success('基本信息已保存')
    }
  }catch(e){
    const err=toApiError(e)
    const cols=['code','name','description','deptIds']
    let hit=0
    for(let i=0;i<err.errors.length;i++){
      const cur=err.errors[i]
      if(cols.includes(cur.field)){errs[cur.field]=cur.message;hit++}
    }
    if(hit>0) ElMessage.error(err.message||'请修正标红的内容')
    else showError(err)
  }finally{
    dlg.saving=false
  }
}

function depts(row:TemplateAdminItem){
  return row.deptNames.length?row.deptNames.join('、'):'全部部门'
}
</script>

<template>
  <div class="page admin-page">
    <header class="sheet-head">
      <div>
        <h2 class="sheet-title">流程模板</h2>
        <p class="sheet-sub">内置模板表单固定，只能调整审批节点；停用后员工不能新建，审批中的申请不受影响。</p>
      </div>
    </header>

    <div class="toolbar list-filters">
      <el-input v-model="key" :prefix-icon="Search" placeholder="名称或编码" clearable />
      <el-select v-model="cat" placeholder="全部类别" clearable>
        <el-option value="BUILTIN" label="内置模板" />
        <el-option value="CUSTOM" label="自定义模板" />
      </el-select>
      <div class="list-actions">
        <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
        <el-button type="primary" :icon="Plus" @click="openNew">新建自定义模板</el-button>
      </div>
    </div>

    <el-skeleton v-if="loading && !ready" :rows="6" animated />
    <el-table v-else v-loading="loading" :data="rows" row-key="id" class="eas-row-table">
      <el-table-column label="模板名称" min-width="200">
        <template #default="{ row }">
          <router-link :to="url(row.id)" class="name-link cell-link">{{ row.name }}</router-link>
          <div v-if="row.description" class="muted small desc">{{ row.description }}</div>
        </template>
      </el-table-column>
      <el-table-column label="编码" min-width="120">
        <template #default="{ row }"><span class="small mono">{{ row.code }}</span></template>
      </el-table-column>
      <el-table-column label="类别" width="80" align="center">
        <template #default="{ row }">
          <el-tag size="small" effect="plain" :type="row.category === 'BUILTIN' ? 'warning' : 'primary'">
            {{ row.category === 'BUILTIN' ? '内置' : '自定义' }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="业务类型" width="110">
        <template #default="{ row }">{{ APP_TYPE_LABEL[row.bizType as TemplateAdminItem['bizType']] ?? row.bizType }}</template>
      </el-table-column>
      <el-table-column label="适用部门" min-width="160" show-overflow-tooltip>
        <template #default="{ row }">
          <span :class="{ muted: !row.deptNames.length }">{{ depts(row as TemplateAdminItem) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="启用" width="80" align="center">
        <template #default="{ row }">
          <el-switch
            :model-value="row.enabled"
            :loading="tid === row.id"
            :before-change="() => toggle(row as TemplateAdminItem)"
          />
        </template>
      </el-table-column>
      <el-table-column label="当前版本" width="130">
        <template #default="{ row }">
          <span v-if="row.currentVersionNo">v{{ row.currentVersionNo }}</span>
          <span v-else class="muted">未发布</span>
          <el-tag v-if="row.hasDraft" size="small" type="warning" class="draft-tag">有草稿</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="使用次数" width="90" align="right">
        <template #default="{ row }"><span class="eas-tnum">{{ row.usageCount }}</span></template>
      </el-table-column>
      <el-table-column label="更新时间" width="150">
        <template #default="{ row }">{{ fmtDateTime(row.updatedAt) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="110">
        <template #default="{ row }">
          <span class="row-actions">
            <el-button link type="primary" @click="router.push(url(row.id))">设计</el-button>
            <el-button link type="primary" @click="openEdit(row as TemplateAdminItem)">编辑</el-button>
          </span>
        </template>
      </el-table-column>
      <template #empty>
        <ListEmpty :filtered="filtered" @reset="reset" />
      </template>
    </el-table>

    <el-dialog
      v-model="dlg.show"
      :title="dlg.mode === 'create' ? '新建自定义模板' : '编辑模板基本信息'"
      width="min(560px, 92vw)"
      :close-on-click-modal="false"
      append-to-body
    >
      <el-form ref="fref" :model="form" :rules="rules" label-position="top" @submit.prevent>
        <el-form-item label="模板编码" prop="code" :error="errs.code">
          <el-input
            v-model="form.code"
            class="mono"
            maxlength="32"
            placeholder="如 LEAVE_REQUEST"
            :disabled="dlg.mode === 'edit'"
            @blur="form.code = form.code.trim().toUpperCase()"
          />
          <div class="muted small hint">
            {{ dlg.mode === 'edit' ? '编码创建后不可修改。' : '大写字母开头，只含大写字母、数字、下划线，2–32 位；创建后不可修改。' }}
          </div>
        </el-form-item>
        <el-form-item label="模板名称" prop="name" :error="errs.name">
          <el-input v-model="form.name" maxlength="50" show-word-limit placeholder="如 请假申请" />
        </el-form-item>
        <el-form-item label="说明" prop="description" :error="errs.description">
          <el-input
            v-model="form.description"
            type="textarea"
            :rows="3"
            maxlength="200"
            show-word-limit
            placeholder="向员工说明适用场景，可不填"
          />
        </el-form-item>
        <el-form-item label="适用部门" prop="deptIds" :error="errs.deptIds">
          <el-select
            v-model="form.deptIds"
            multiple
            filterable
            clearable
            collapse-tags
            collapse-tags-tooltip
            :max-collapse-tags="4"
            placeholder="不选表示全部部门"
            style="width: 100%"
          >
            <el-option v-for="d in dict.departments" :key="d.id" :value="d.id" :label="d.name" />
          </el-select>
          <div class="muted small hint">为空表示全部部门可用。</div>
        </el-form-item>
        <div v-if="dlg.mode === 'create'" class="muted small hint">
          创建后将生成空的 v1 草稿，进入设计页添加表单字段和审批节点，校验通过后发布。
        </div>
        <div v-else-if="dlg.builtin" class="muted small hint">内置模板的表单固定，审批节点请在“设计”中调整。</div>
      </el-form>
      <template #footer>
        <el-button @click="dlg.show = false">取消</el-button>
        <el-button type="primary" :loading="dlg.saving" @click="submit">
          {{ dlg.mode === 'create' ? '创建并设计' : '保存' }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.name-link {
  font-weight: 600;
}
.name-link:hover {
  text-decoration: underline;
  text-decoration-color: var(--eas-mustard);
  text-decoration-thickness: 2px;
  text-underline-offset: 4px;
}
.desc {
  line-height: 1.4;
  margin-top: 2px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.draft-tag {
  margin-left: 6px;
}
.hint {
  line-height: 1.5;
  margin-top: 4px;
  width: 100%;
}
</style>
