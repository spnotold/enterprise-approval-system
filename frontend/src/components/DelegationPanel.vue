<script setup lang="ts">
import { ref } from 'vue'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus'
import { confirmDialog } from '@/composables/useAction'
import { addDays, isDateString, todayShanghai } from '@/lib/datetime'
import { delegationHint, delegationRules, delegationStatus, useDelegations } from '@/lib/useDelegations'
import { useAuthStore } from '@/stores/auth'

const auth = useAuthStore()
const visible = ref(false)
const { state, form, rows, candidates, busy, maxEnd, reasonLength, changeStart, refresh, beginCreate, cancelCreate, submit, revoke } = useDelegations({
  currentUser: () => auth.me, today: todayShanghai, addDays, isDateString,
  confirmRevoke: message => confirmDialog({ title: '撤销委托', message, confirmText: '确认撤销', danger: true }),
  success: message => ElMessage.success(message),
})

function open() {
  visible.value = true
  void refresh()
}

// 选择器传入本地日历上的日期；只比较年月日，不将本地午夜转换为上海时间。
function disableStart(date: Date) {
  return dayjs(date).format('YYYY-MM-DD') < state.today
}
function disableEnd(date: Date) {
  const value = dayjs(date).format('YYYY-MM-DD')
  return value < form.startDate || value > maxEnd.value
}
</script>

<template>
  <el-button type="primary" plain @click="open">审批委托</el-button>
  <el-dialog
    v-model="visible" title="审批委托" width="min(640px, calc(100vw - 32px))" top="6vh" append-to-body
    :close-on-click-modal="false" :close-on-press-escape="state.pending === null" :show-close="state.pending === null"
    @close="cancelCreate"
  >
    <div class="delegations">
      <p class="hint">{{ delegationHint }}</p>
      <div class="actions">
        <el-button v-if="!state.editing" type="primary" :disabled="busy || !!state.listError" @click="beginCreate">新建委托</el-button>
        <strong v-else>新建委托</strong>
        <el-button text :disabled="busy" @click="refresh">刷新</el-button>
      </div>

      <section v-if="state.editing" class="editor">
        <p class="hint">{{ delegationRules }}</p>
        <p v-if="state.loadingCandidates" role="status">正在加载受托人…</p>
        <div v-else-if="state.candidateError" role="alert" class="error">
          受托人加载失败：{{ state.candidateError }}
          <el-button link type="primary" :disabled="busy" @click="refresh">重试</el-button>
        </div>
        <p v-else-if="!candidates.length">本部门暂无可受托的同事</p>
        <el-form v-else label-position="top" :disabled="busy" @submit.prevent="submit">
          <el-form-item label="受托人" required>
            <el-select v-model="form.delegateId" filterable placeholder="请选择本部门同事">
              <el-option v-for="person in candidates" :key="person.id" :value="person.id" :label="person.label" />
            </el-select>
          </el-form-item>
          <div class="dates">
            <el-form-item label="开始日期" required>
              <el-date-picker
                :model-value="form.startDate" type="date" value-format="YYYY-MM-DD" :editable="false" :clearable="false"
                :disabled-date="disableStart" @update:model-value="changeStart"
              />
            </el-form-item>
            <el-form-item label="结束日期" required>
              <el-date-picker
                v-model="form.endDate" type="date" value-format="YYYY-MM-DD" :editable="false" :clearable="false"
                :disabled-date="disableEnd"
              />
            </el-form-item>
          </div>
          <p class="hint">按上海时间，从今天起可选，含首尾日期最长 90 天。</p>
          <el-form-item :label="`委托原因（${reasonLength}/200）`" required>
            <el-input v-model="form.reason" type="textarea" :rows="3" placeholder="请填写委托原因（5–200 字）" />
          </el-form-item>
        </el-form>
        <div class="actions">
          <el-button :disabled="state.pending !== null" @click="cancelCreate">取消</el-button>
          <el-button
            v-if="candidates.length" type="primary" :disabled="busy || !!state.listError"
            :loading="state.pending === 'create'" @click="submit"
          >确认委托</el-button>
        </div>
      </section>

      <el-alert v-if="state.error" :title="state.error" type="error" show-icon :closable="false" />
      <el-radio-group v-model="state.tab" aria-label="委托方向" :disabled="state.pending !== null">
        <el-radio-button value="sent">我委托的</el-radio-button>
        <el-radio-button value="received">委托给我的</el-radio-button>
      </el-radio-group>
      <p v-if="state.loading" role="status">正在加载委托记录…</p>
      <div v-else-if="state.listError" role="alert" class="error">
        委托记录加载失败：{{ state.listError }}
        <el-button link type="primary" :disabled="busy" @click="refresh">重试</el-button>
      </div>
      <p v-else-if="!rows.length" class="hint">{{ state.tab === 'sent' ? '还没有发出委托' : '还没有收到委托' }}</p>
      <div v-else>
        <article v-for="row in rows" :key="row.id" class="record">
          <div class="record-head">
            <strong>{{ row.person.realName }}<span v-if="row.person.deptName">（{{ row.person.deptName }}）</span></strong>
            <el-tag :type="row.status === 'ACTIVE' ? 'success' : row.status === 'SCHEDULED' ? 'primary' : 'info'">
              {{ delegationStatus[row.status] }}
            </el-tag>
            <el-button v-if="row.revocable && !state.editing" type="danger" text :disabled="busy" :loading="state.pending === row.id" @click="revoke(row.id)">撤销</el-button>
          </div>
          <div class="hint">{{ row.startDate }} 至 {{ row.endDate }}</div>
          <div class="reason">{{ row.reason }}</div>
        </article>
      </div>
    </div>
  </el-dialog>
</template>

<style scoped>
.delegations {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  color: var(--eas-ink);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
p { margin: 0; }
.hint { color: var(--eas-ink-2); font-size: var(--eas-fs-note); }
.error { color: var(--eas-danger); }
.actions, .record-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.actions { justify-content: space-between; }
.editor, .record { border-top: 2px dashed var(--eas-rule); padding-top: 14px; }
.editor .hint { margin-bottom: 12px; }
.editor .actions { margin-top: 12px; }
.dates { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.dates :deep(.el-form-item) { min-width: 0; margin-bottom: 4px; }
.dates :deep(.el-date-editor) { width: 100%; }
.record + .record { margin-top: 16px; }
.record-head strong { min-width: 0; margin-right: auto; }
.record .hint, .reason { margin-top: 4px; }
.reason { white-space: pre-wrap; }
@media (max-width: 480px) {
  .dates { grid-template-columns: minmax(0, 1fr); gap: 8px; }
}
</style>
