<script setup lang="ts">
import { computed, nextTick, provide, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import type { AppType, FieldType, FormField, FormSchema, NodeConfig, NodeDef, ValidationIssue } from '@/lib/types'
import { APP_TYPE_LABEL } from '@/lib/labels'
import { confirmDialog } from '@/composables/useAction'
import FieldLibrary from './FieldLibrary.vue'
import FormCanvas from './FormCanvas.vue'
import FieldProps from './FieldProps.vue'
import NodeList from './NodeList.vue'
import NodeEditor from './NodeEditor.vue'
import {
  MAX_NODES,
  USER_NAMES_KEY,
  conditionVars,
  errCount,
  fieldProblems,
  issuesUnder,
  newField,
  newNode,
  nodeProblems,
  normalizeIssuePath,
  parseTarget,
  uidOf,
} from './utils'

const formSchema=defineModel<FormSchema>('formSchema',{required:true})
const nodeConfig=defineModel<NodeConfig>('nodeConfig',{required:true})

const props=withDefaults(
  defineProps<{
    readonly?:boolean
    builtin?:AppType|null
    issues?:ValidationIssue[]
  }>(),
  {readonly:false,builtin:null,issues:()=>[]},
)

const names=reactive<Record<number,string>>({})
provide(USER_NAMES_KEY,names)

const root=ref<HTMLElement|null>(null)
const locked=computed(()=>props.readonly||!!props.builtin)
const tab=ref<'form'|'flow'>(props.builtin?'flow':'form')
const fidx=ref<number|null>(null)
const nidx=ref<number|null>(null)

const fields=computed<FormField[]>(()=>formSchema.value.fields??[])
const nodes=computed<NodeDef[]>(()=>nodeConfig.value.nodes??[])
const vars=computed(()=>conditionVars(formSchema.value,props.builtin))

watch(()=>formSchema.value,(s)=>(fidx.value=s.fields?.length?0:null),{immediate:true})
watch(()=>nodeConfig.value,(c)=>(nidx.value=c.nodes?.length?0:null),{immediate:true})

const curField=computed(()=>(fidx.value==null?null:(fields.value[fidx.value]??null)))
const curNode=computed(()=>(nidx.value==null?null:(nodes.value[nidx.value]??null)))

const fmaps=computed(()=>fields.value.map((_,i)=>issuesUnder(props.issues,'field',i)))
const nmaps=computed(()=>nodes.value.map((_,i)=>issuesUnder(props.issues,'node',i)))
const fcnts=computed(()=>fmaps.value.map(errCount))
const ncnts=computed(()=>nmaps.value.map(errCount))
const fwarns=computed(()=>(locked.value?[]:fields.value.map((f,i)=>errCount(fieldProblems(f,i,fields.value)))))
const nwarns=computed(()=>(props.readonly?[]:nodes.value.map((n)=>errCount(nodeProblems(n,vars.value)))))

const ferrs=computed(()=>{
  const out:ValidationIssue[]=[]
  for(let i=0;i<props.issues.length;i++){
    const cur=props.issues[i]
    const hit=parseTarget(cur.path)
    if(hit.kind==='fields'||(hit.kind==='field'&&hit.index>=fields.value.length)) out.push(cur)
  }
  return out
})
const nerrs=computed(()=>{
  const out:ValidationIssue[]=[]
  for(let i=0;i<props.issues.length;i++){
    const cur=props.issues[i]
    const hit=parseTarget(cur.path)
    if(hit.kind==='nodes'||(hit.kind==='node'&&hit.index>=nodes.value.length)) out.push(cur)
  }
  return out
})

function total(arr:number[]):number{
  let sum=0
  for(let i=0;i<arr.length;i++) sum+=arr[i]
  return sum
}

const ftotal=computed(()=>total(fcnts.value)+ferrs.value.length)
const ntotal=computed(()=>total(ncnts.value)+nerrs.value.length)

function getFields():FormField[]{
  if(!formSchema.value.fields) formSchema.value.fields=[]
  return formSchema.value.fields
}

async function addField(type:FieldType,at?:number){
  if(locked.value) return
  const list=getFields()
  const item=newField(type,list)
  const pos=typeof at==='number'&&at>=0&&at<=list.length?at:list.length
  list.splice(pos,0,item)
  fidx.value=pos
  await focusPath(`fields[${pos}]`)
}

function move<T>(list:T[],i:number,dir:-1|1,sel:{value:number|null}){
  const j=i+dir
  if(j<0||j>=list.length) return
  const [it]=list.splice(i,1)
  list.splice(j,0,it)
  if(sel.value===i) sel.value=j
  else if(sel.value===j) sel.value=i
}

// 拖拽调顺序后顺带把选中的下标跟着挪对，不然右侧属性面板会跳到别处
function reorder<T>(list:T[],from:number,to:number,sel:{value:number|null}){
  if(from===to||from<0||to<0||from>=list.length||to>=list.length) return
  const [it]=list.splice(from,1)
  list.splice(to,0,it)
  if(sel.value===from) sel.value=to
  else if(sel.value!=null){
    if(from<sel.value&&to>=sel.value) sel.value--
    else if(from>sel.value&&to<=sel.value) sel.value++
  }
}

function moveField(i:number,dir:-1|1){move(getFields(),i,dir,fidx)}
function sortField(from:number,to:number){reorder(getFields(),from,to,fidx)}
function moveNode(i:number,dir:-1|1){move(getNodes(),i,dir,nidx)}
function sortNode(from:number,to:number){reorder(getNodes(),from,to,nidx)}

function fixSel(i:number,sel:{value:number|null},len:number){
  if(sel.value==null) return
  if(sel.value===i) sel.value=len===0?null:Math.min(i,len-1)
  else if(sel.value>i) sel.value--
}

function refsOf(key:string):string[]{
  const out:string[]=[]
  if(!key) return out
  for(let i=0;i<fields.value.length;i++){
    const f=fields.value[i]
    if(f.key!==key&&f.rules?.notBefore===key) out.push(`字段“${f.label||f.key}”的“不早于”`)
  }
  for(let i=0;i<nodes.value.length;i++){
    const n=nodes.value[i]
    const list=n.condition?.rules??[]
    for(let j=0;j<list.length;j++){
      if(list[j].var===key){out.push(`节点“${n.name||n.nodeKey}”的条件`);break}
    }
  }
  return out
}

async function delField(i:number){
  const list=getFields()
  const cur=list[i]
  if(!cur) return
  const refs=refsOf(cur.key)
  const ok=await confirmDialog({
    title:'删除字段',
    message:`确定删除字段“${cur.label||cur.key}”吗？${refs.length?`该字段被${refs.join('、')}引用，删除后需要另行调整。`:''}`,
    danger:true,
    confirmText:'删除',
  })
  if(!ok) return
  list.splice(i,1)
  fixSel(i,fidx,list.length)
}

function setField(f:FormField){
  if(fidx.value!=null) getFields()[fidx.value]=f
}

// 整张表只能有一个统计金额，勾了当前这个就把别的取消掉
function onStat(){
  const cur=curField.value
  for(let i=0;i<fields.value.length;i++){
    if(fields.value[i]!==cur&&fields.value[i].statAmount) fields.value[i].statAmount=undefined
  }
}

// 改字段 key 时把“不早于”和节点条件里的旧引用顺手换掉，省得等会校验报错
function onRename(oldKey:string,newKey:string){
  let cnt=0
  const cur=curField.value
  for(let i=0;i<fields.value.length;i++){
    const f=fields.value[i]
    if(f!==cur&&f.rules?.notBefore===oldKey){
      f.rules.notBefore=newKey
      cnt++
    }
  }
  for(let i=0;i<nodes.value.length;i++){
    const list=nodes.value[i].condition?.rules??[]
    for(let j=0;j<list.length;j++){
      if(list[j].var===oldKey){
        list[j].var=newKey
        cnt++
      }
    }
  }
  if(cnt>0) ElMessage.info(`已同步更新 ${cnt} 处对“${oldKey}”的引用`)
}

function getNodes():NodeDef[]{
  if(!nodeConfig.value.nodes) nodeConfig.value.nodes=[]
  return nodeConfig.value.nodes
}

async function addNode(){
  if(props.readonly) return
  const list=getNodes()
  if(list.length>=MAX_NODES){
    ElMessage.warning(`最多 ${MAX_NODES} 个节点`)
    return
  }
  list.push(newNode(list))
  nidx.value=list.length-1
  await focusPath(`nodes[${list.length-1}]`)
}

async function delNode(i:number){
  const list=getNodes()
  const cur=list[i]
  if(!cur) return
  const ok=await confirmDialog({
    title:'删除节点',
    message:`确定删除节点“${cur.name||cur.nodeKey}”吗？`,
    danger:true,
    confirmText:'删除',
  })
  if(!ok) return
  list.splice(i,1)
  fixSel(i,nidx,list.length)
}

function setNode(n:NodeDef){
  if(nidx.value!=null) getNodes()[nidx.value]=n
}

function prefixes(p:string):string[]{
  const out=[p]
  let cur=p
  for(;;){
    const next=cur.replace(/(\.[^.[\]]+|\[\d+\])$/,'')
    if(next===cur||!next) break
    out.push(next)
    cur=next
  }
  return out
}

function findEl(p:string):HTMLElement|null{
  const el=root.value?.querySelector(`[data-path="${CSS.escape(p)}"]`)
  return el instanceof HTMLElement?el:null
}

function flash(el:HTMLElement){
  el.classList.remove('tpl-locate-flash')
  // 读一下 offsetWidth 强行触发重排，连点两次也能重新闪
  void el.offsetWidth
  el.classList.add('tpl-locate-flash')
  window.setTimeout(()=>el.classList.remove('tpl-locate-flash'),1600)
}

async function focusPath(path:string,hi=false){
  await nextTick()
  await nextTick()
  const list=prefixes(path)
  const card=findEl(list[list.length-1])
  let target:HTMLElement|null=null
  for(let i=0;i<list.length-1;i++){
    const el=findEl(list[i])
    if(el){target=el;break}
  }
  if(card){
    card.scrollIntoView({behavior:target?'auto':'smooth',block:'nearest'})
    if(hi) flash(card)
  }
  if(target){
    target.scrollIntoView({behavior:'smooth',block:'center'})
    if(hi) flash(target)
    const input=target.querySelector('input, textarea')
    if(input instanceof HTMLElement&&!input.hasAttribute('disabled')) input.focus({preventScroll:true})
  }
}

async function locate(path:string|null|undefined):Promise<boolean>{
  const hit=parseTarget(path)
  const norm=normalizeIssuePath(path)??''
  switch(hit.kind){
    case 'field':
      tab.value='form'
      if(hit.index>=fields.value.length){
        ElMessage.warning('该字段已不存在，请重新校验')
        return true
      }
      fidx.value=hit.index
      await focusPath(norm,true)
      return true
    case 'node':
      tab.value='flow'
      if(hit.index>=nodes.value.length){
        ElMessage.warning('该节点已不存在，请重新校验')
        return true
      }
      nidx.value=hit.index
      await focusPath(norm,true)
      return true
    case 'fields':
      tab.value='form'
      return true
    case 'nodes':
      tab.value='flow'
      return true
    default:
      return false
  }
}

defineExpose({locate})
</script>

<template>
  <div ref="root" class="tpl-designer">
    <el-tabs v-model="tab">
      <el-tab-pane name="form">
        <template #label>
          <span class="tab-label">
            表单字段
            <el-badge v-if="ftotal" :value="ftotal" type="danger" class="tab-badge" />
          </span>
        </template>

        <el-alert
          v-if="builtin"
          type="info"
          show-icon
          :closable="false"
          class="mb"
          title="内置模板表单固定，只能调整审批节点"
          :description="`${APP_TYPE_LABEL[builtin]}的表单字段与校验规则由系统内置，不在此配置。`"
        />
        <el-alert
          v-for="(it, k) in ferrs"
          :key="`f${k}`"
          type="error"
          show-icon
          :closable="false"
          class="mb"
          :title="it.message"
          :description="it.path ? `${it.code}（${it.path}）` : it.code"
        />

        <div class="cols" :class="{ 'no-lib': locked }">
          <aside v-if="!locked" class="col col-lib sheet">
            <FieldLibrary @add="addField" />
          </aside>
          <section class="col col-main sheet">
            <FormCanvas
              :fields="fields"
              :selected="fidx"
              :readonly="locked"
              :issue-counts="fcnts"
              :warn-counts="fwarns"
              :empty-text="
                builtin ? '内置模板的表单由系统固定，不在此展示' : readonly ? '该版本没有字段' : '暂无字段，点击左侧字段库添加'
              "
              @select="(i) => (fidx = i)"
              @move="moveField"
              @reorder="sortField"
              @drop-type="addField"
              @remove="delField"
            />
          </section>
          <aside class="col col-side sheet">
            <FieldProps
              v-if="curField && fidx !== null"
              :key="uidOf(curField)"
              :field="curField"
              :fields="fields"
              :index="fidx"
              :readonly="locked"
              :issues="fmaps[fidx]"
              @update:field="setField"
              @stat-amount="onStat"
              @rename-key="onRename"
            />
            <el-empty v-else :image-size="64" description="选择画布中的字段以查看属性" />
          </aside>
        </div>
      </el-tab-pane>

      <el-tab-pane name="flow">
        <template #label>
          <span class="tab-label">
            审批节点
            <el-badge v-if="ntotal" :value="ntotal" type="danger" class="tab-badge" />
          </span>
        </template>

        <el-alert
          v-for="(it, k) in nerrs"
          :key="`n${k}`"
          type="error"
          show-icon
          :closable="false"
          class="mb"
          :title="it.message"
          :description="it.path ? `${it.code}（${it.path}）` : it.code"
        />

        <div class="cols flow">
          <section class="col col-main sheet">
            <NodeList
              :nodes="nodes"
              :selected="nidx"
              :vars="vars"
              :readonly="readonly"
              :issue-counts="ncnts"
              :warn-counts="nwarns"
              @select="(i) => (nidx = i)"
              @move="moveNode"
              @reorder="sortNode"
              @remove="delNode"
              @add="addNode"
            />
          </section>
          <aside class="col col-side sheet">
            <NodeEditor
              v-if="curNode && nidx !== null"
              :key="uidOf(curNode)"
              :node="curNode"
              :index="nidx"
              :vars="vars"
              :readonly="readonly"
              :issues="nmaps[nidx]"
              @update:node="setNode"
            />
            <el-empty v-else :image-size="64" description="选择左侧节点以查看属性" />
          </aside>
        </div>
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<style scoped>
.tpl-designer {
  font-variant-numeric: tabular-nums;
  min-width: 0;
}
.tpl-designer :deep(.mono) {
  font-family: var(--eas-font-sans);
  font-variant-numeric: tabular-nums;
}
.tpl-designer :deep(.el-button.is-link) {
  min-width: 32px;
  min-height: 32px;
}
.tab-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.tab-badge :deep(.el-badge__content) {
  position: static;
  transform: none;
}
.mb {
  margin-bottom: 12px;
}
.cols {
  display: grid;
  gap: 20px;
  align-items: start;
  grid-template-columns: 176px minmax(0, 1fr) minmax(340px, 400px);
}
.cols.no-lib {
  grid-template-columns: minmax(0, 1fr) minmax(340px, 420px);
}
.cols.flow {
  grid-template-columns: minmax(0, 1fr) minmax(420px, 540px);
}
.col {
  min-width: 0;
  padding: 16px;
}
.col-side {
  position: sticky;
  top: 8px;
  max-height: calc(100vh - 96px);
  overflow: auto;
}
@media (max-width: 1199px) {
  .cols,
  .cols.no-lib,
  .cols.flow {
    grid-template-columns: minmax(0, 1fr);
  }
  .col-side {
    position: static;
    max-height: none;
    overflow: visible;
  }
}
</style>

<style>
@keyframes tpl-locate-flash {
  0%,
  60% {
    box-shadow: 0 0 0 3px var(--eas-danger);
  }
  100% {
    box-shadow: 0 0 0 0 transparent;
  }
}
.tpl-locate-flash {
  border-radius: var(--eas-radius-panel);
  animation: tpl-locate-flash 1.6s var(--eas-ease);
}
@media (prefers-reduced-motion: reduce) {
  .tpl-locate-flash {
    animation: none;
  }
}
</style>
