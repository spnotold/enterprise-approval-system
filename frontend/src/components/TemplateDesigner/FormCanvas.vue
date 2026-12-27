<script setup lang="ts">
import { ref } from 'vue'
import { ArrowDown, ArrowUp, Calendar, Delete, Upload, WarningFilled } from '@element-plus/icons-vue'
import type { FieldType, FormField } from '@/lib/types'
import { FIELD_TYPE_LABEL } from '@/lib/labels'
import { uidOf } from './utils'

const props=withDefaults(
  defineProps<{
    fields:FormField[]
    selected:number|null
    readonly?:boolean
    issueCounts?:number[]
    warnCounts?:number[]
    emptyText?:string
  }>(),
  {readonly:false,issueCounts:()=>[],warnCounts:()=>[],emptyText:'暂无字段，点击左侧字段库添加'},
)

const emit=defineEmits<{
  select:[index:number]
  move:[index:number,delta:-1|1]
  remove:[index:number]
  reorder:[from:number,to:number]
  dropType:[type:FieldType,targetIndex?:number]
}>()

const target=ref<number|null>(null)
const over=ref(false)

function dragStart(e:DragEvent,idx:number){
  if(props.readonly||!e.dataTransfer) return
  e.dataTransfer.setData('application/x-eas-field-index',String(idx))
  e.dataTransfer.setData('text/plain',String(idx))
  e.dataTransfer.effectAllowed='move'
}

function dragOver(e:DragEvent,idx:number){
  if(props.readonly) return
  e.preventDefault()
  if(e.dataTransfer){
    e.dataTransfer.dropEffect=e.dataTransfer.types.includes('application/x-eas-field-type')?'copy':'move'
  }
  target.value=idx
}

function dragLeave(_e:DragEvent,idx:number){
  if(target.value===idx) target.value=null
}

function drop(e:DragEvent,idx:number){
  if(props.readonly) return
  e.preventDefault()
  target.value=null
  over.value=false
  const type=e.dataTransfer?.getData('application/x-eas-field-type') as FieldType|undefined
  const raw=e.dataTransfer?.getData('application/x-eas-field-index')
  if(type){
    emit('dropType',type,idx)
  }else if(raw!==undefined&&raw!==''){
    const from=Number(raw)
    if(!Number.isNaN(from)&&from!==idx) emit('reorder',from,idx)
  }
}

function boxOver(e:DragEvent){
  if(props.readonly) return
  e.preventDefault()
  over.value=true
}

function boxLeave(){
  over.value=false
}

function boxDrop(e:DragEvent){
  if(props.readonly) return
  e.preventDefault()
  over.value=false
  target.value=null
  const type=e.dataTransfer?.getData('application/x-eas-field-type') as FieldType|undefined
  if(type) emit('dropType',type)
}
</script>

<template>
  <div
    class="form-canvas"
    :class="{ 'is-drop-active': over && fields.length === 0 }"
    @dragover="boxOver"
    @dragleave="boxLeave"
    @drop="boxDrop"
  >
    <div class="panel-title">
      表单画布
      <span class="muted small">共 {{ fields.length }} 个字段</span>
    </div>
    <el-empty v-if="fields.length === 0" :image-size="64" :description="emptyText" />
    <div
      v-for="(f, i) in fields"
      :key="uidOf(f)"
      class="field-card"
      :class="{
        'is-selected': selected === i,
        'has-issue': (issueCounts[i] ?? 0) > 0,
        'is-drop-target': target === i,
      }"
      :data-path="`fields[${i}]`"
      :draggable="!readonly"
      role="button"
      tabindex="0"
      @click="emit('select', i)"
      @keydown.enter.self="emit('select', i)"
      @keydown.space.self.prevent="emit('select', i)"
      @dragstart="dragStart($event, i)"
      @dragover.stop="dragOver($event, i)"
      @dragleave.stop="dragLeave($event, i)"
      @drop.stop="drop($event, i)"
    >
      <div class="card-head">
        <el-tag size="small" effect="plain">{{ FIELD_TYPE_LABEL[f.type] ?? f.type }}</el-tag>
        <span class="label">
          <span v-if="f.required" class="req">*</span>{{ f.label || '（未命名）' }}
        </span>
        <span class="muted small key">{{ f.key || '—' }}</span>
        <el-tag v-if="f.type === 'AMOUNT' && f.statAmount" size="small" type="success">统计金额</el-tag>
        <el-badge v-if="(issueCounts[i] ?? 0) > 0" :value="issueCounts[i]" type="danger" class="issue-badge" />
        <el-tooltip v-else-if="(warnCounts[i] ?? 0) > 0" :content="`有 ${warnCounts[i]} 处待完善`" placement="top">
          <el-icon class="warn-icon"><WarningFilled /></el-icon>
        </el-tooltip>
        <span class="flex-1" />
        <span v-if="!readonly" class="card-actions" @click.stop>
          <el-button link :icon="ArrowUp" :disabled="i === 0" title="上移" @click="emit('move', i, -1)" />
          <el-button
            link
            :icon="ArrowDown"
            :disabled="i === fields.length - 1"
            title="下移"
            @click="emit('move', i, 1)"
          />
          <el-button link type="danger" :icon="Delete" title="删除" @click="emit('remove', i)" />
        </span>
      </div>
      <div class="preview" aria-hidden="true">
        <el-input
          v-if="f.type === 'TEXT'"
          size="small"
          disabled
          :placeholder="f.placeholder || '请输入'"
        />
        <el-input
          v-else-if="f.type === 'TEXTAREA'"
          type="textarea"
          :rows="2"
          size="small"
          disabled
          :placeholder="f.placeholder || '请输入'"
        />
        <el-input
          v-else-if="f.type === 'NUMBER'"
          size="small"
          disabled
          :placeholder="f.placeholder || '请输入数字'"
        />
        <el-input v-else-if="f.type === 'AMOUNT'" size="small" disabled :placeholder="f.placeholder || '0.00'">
          <template #prefix>¥</template>
        </el-input>
        <el-input
          v-else-if="f.type === 'DATE'"
          size="small"
          disabled
          :prefix-icon="Calendar"
          :placeholder="f.placeholder || '选择日期'"
        />
        <el-radio-group v-else-if="f.type === 'RADIO'" size="small" disabled :model-value="''">
          <el-radio v-for="(o, k) in f.options ?? []" :key="k" :value="o.value">{{ o.label || o.value }}</el-radio>
          <span v-if="!(f.options ?? []).length" class="muted small">（尚无选项）</span>
        </el-radio-group>
        <el-button v-else-if="f.type === 'ATTACHMENT'" size="small" disabled :icon="Upload">上传附件</el-button>
        <div v-if="f.help" class="muted small help">{{ f.help }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.form-canvas {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  transition:
    outline-color var(--eas-dur-fast) var(--eas-ease),
    background-color var(--eas-dur-fast) var(--eas-ease);
}
.form-canvas.is-drop-active {
  outline: 2px dashed var(--eas-primary);
  outline-offset: 4px;
  background: var(--eas-sky-tint);
  border-radius: var(--eas-radius-control);
  padding: 4px;
}
.panel-title {
  font-family: var(--eas-font-display);
  font-size: var(--eas-fs-16);
  font-weight: 600;
  letter-spacing: var(--eas-display-tracking);
  color: var(--eas-ink);
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 2px dashed var(--eas-rule);
}
.field-card {
  border: 0;
  border-radius: var(--eas-radius-control);
  padding: 12px 14px;
  background: var(--eas-field);
  cursor: pointer;
  outline: none;
  transition:
    background-color var(--eas-dur-fast) var(--eas-ease),
    box-shadow var(--eas-dur-fast) var(--eas-ease);
}
.field-card:hover {
  background: var(--eas-row-hover);
}
.field-card:focus-visible {
  outline: 2px solid var(--eas-ink);
  outline-offset: 2px;
}
.field-card.is-selected {
  box-shadow: var(--eas-offset-mark);
}
.field-card.is-drop-target {
  outline: 2px dashed var(--eas-primary) !important;
  outline-offset: 2px;
  background: var(--eas-sky-tint) !important;
}
.field-card.has-issue {
  background: var(--eas-danger-tint);
  box-shadow: inset 4px 0 0 var(--eas-danger);
}
.field-card.has-issue.is-selected {
  box-shadow: var(--eas-offset-mark), inset 4px 0 0 var(--eas-danger);
}
.card-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 24px;
  flex-wrap: wrap;
}
.label {
  font-weight: 500;
  word-break: break-all;
}
.req {
  color: var(--eas-danger);
  margin-right: 2px;
}
.key {
  word-break: break-all;
}
.issue-badge :deep(.el-badge__content) {
  position: static;
  transform: none;
}
.warn-icon {
  color: var(--eas-warning);
}
.card-actions {
  display: inline-flex;
  gap: 0;
}
.card-actions .el-button + .el-button {
  margin-left: 4px;
}
.preview {
  margin-top: 10px;
  pointer-events: none;
}
.help {
  margin-top: 4px;
}
</style>
