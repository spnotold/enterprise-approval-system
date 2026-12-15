<script setup lang="ts">
import { computed, ref } from 'vue'
import { onLoad, onPullDownRefresh } from '@dcloudio/uni-app'
import EmptyState from '@/components/EmptyState.vue'
import FormItem from '@/components/FormItem.vue'
import NoticeBanner from '@/components/NoticeBanner.vue'
import { canDelegate, delegationHint, delegationRules, delegationStatus, useDelegations } from '@/lib/useDelegations'
import { auth, requireLogin } from '@/stores/auth'
import { confirm, toast } from '@/utils/feedback'
import { addDays, isDateString, todayCN } from '@/utils/time'
import { pickerValue, type UniPickerChangeEvent } from '@/utils/uniEvent'

const ready = ref(false)
const allowed = computed(() => canDelegate(auth.state.me))
const { state, form, rows, candidates, busy, maxEnd, reasonLength, changeStart, refresh, beginCreate, cancelCreate, submit, revoke } = useDelegations({
  currentUser: () => auth.state.me, today: todayCN, addDays, isDateString,
  confirmRevoke: content => confirm({ title: '撤销委托', content, confirmText: '确认撤销', danger: true }),
  success: message => toast(message, 'success'),
})

async function load() {
  if (!(await requireLogin())) return
  ready.value = true
  if (allowed.value) await refresh()
}
onLoad(load)
onPullDownRefresh(async () => {
  try { await load() } finally { uni.stopPullDownRefresh() }
})

const candidateIndex = computed(() => candidates.value.findIndex(person => person.id === form.delegateId))
function selectPerson(event: Event | UniPickerChangeEvent) {
  form.delegateId = candidates.value[Number(pickerValue(event))]?.id ?? null
}
function selectDate(field: 'startDate' | 'endDate', event: Event | UniPickerChangeEvent) {
  const date = String(pickerValue(event))
  if (field === 'startDate') changeStart(date)
  else form.endDate = date
}
</script>

<template>
  <view class="page delegations">
    <NoticeBanner />
    <EmptyState v-if="!ready" kind="none" text="正在加载…" />
    <EmptyState v-else-if="!auth.state.me" kind="none" text="个人信息加载失败" action-text="重试" @action="load" />
    <view v-else-if="!allowed" class="card">当前账号不能使用审批委托。</view>
    <template v-else>
      <view class="hint mb">{{ delegationHint }}</view>
      <view v-if="!state.editing" class="row between controls">
        <button class="btn btn-primary" :disabled="busy || !!state.listError" @tap="beginCreate">新建委托</button>
        <view class="link-btn" hover-class="is-pressed" @tap="refresh">刷新</view>
      </view>
      <view v-else class="card editor">
        <view class="card-title">
          <text>新建委托</text>
          <view class="link-btn" hover-class="is-pressed" @tap="refresh">刷新</view>
        </view>
        <view class="hint">{{ delegationRules }}</view>
        <EmptyState v-if="state.loadingCandidates" kind="none" text="正在加载受托人…" />
        <EmptyState v-else-if="state.candidateError" kind="none" :text="`受托人加载失败：${state.candidateError}`" action-text="重试" @action="refresh" />
        <EmptyState v-else-if="!candidates.length" kind="none" text="本部门暂无可受托的同事" />
        <template v-else>
          <FormItem label="受托人" required>
            <picker :range="candidates" range-key="label" :value="candidateIndex < 0 ? 0 : candidateIndex" :disabled="busy" @change="selectPerson">
              <view class="picker-value">
                <text v-if="candidateIndex < 0" class="placeholder">请选择本部门同事</text>
                <text v-else class="flex1 ellipsis">{{ candidates[candidateIndex].label }}</text>
                <uni-icons type="bottom" size="14" color="var(--eas-ink-2)" />
              </view>
            </picker>
          </FormItem>
          <FormItem label="委托日期" required help="按上海时间，从今天起可选，含首尾日期最长 90 天。">
            <view class="row dates">
              <picker class="flex1" mode="date" :value="form.startDate" :start="state.today" :disabled="busy" @change="selectDate('startDate', $event)">
                <view class="picker-value">{{ form.startDate }}</view>
              </picker>
              <text>至</text>
              <picker class="flex1" mode="date" :value="form.endDate" :start="form.startDate" :end="maxEnd" :disabled="busy" @change="selectDate('endDate', $event)">
                <view class="picker-value">{{ form.endDate }}</view>
              </picker>
            </view>
          </FormItem>
          <FormItem :label="`委托原因（${reasonLength}/200）`" required>
            <textarea
              v-model="form.reason" class="textarea" :maxlength="-1" :disabled="busy"
              placeholder="请填写委托原因（5–200 字）" placeholder-class="placeholder"
            />
          </FormItem>
        </template>
        <view v-if="state.error" class="banner banner-danger">{{ state.error }}</view>
        <view class="row actions">
          <button class="btn flex1" :disabled="state.pending !== null" @tap="cancelCreate">取消</button>
          <button v-if="candidates.length" class="btn btn-primary flex1" :disabled="busy || !!state.listError" :loading="state.pending === 'create'" @tap="submit">确认委托</button>
        </view>
      </view>

      <view class="seg">
        <view class="seg-item" :class="{ active: state.tab === 'sent' }" @tap="state.tab = 'sent'">我委托的</view>
        <view class="seg-item" :class="{ active: state.tab === 'received' }" @tap="state.tab = 'received'">委托给我的</view>
      </view>
      <view v-if="state.error && !state.editing" class="banner banner-danger">{{ state.error }}</view>
      <EmptyState v-if="state.loading" kind="none" text="正在加载委托记录…" />
      <EmptyState v-else-if="state.listError" kind="none" :text="`委托记录加载失败：${state.listError}`" action-text="重试" @action="refresh" />
      <EmptyState v-else-if="!rows.length" :text="state.tab === 'sent' ? '还没有发出委托' : '还没有收到委托'" />
      <view v-for="item in rows" v-else :key="item.id" class="card">
        <view class="row between">
          <view class="flex1 break bold">{{ item.person.realName }}<text v-if="item.person.deptName" class="hint">（{{ item.person.deptName }}）</text></view>
          <text class="tag" :class="{ 'tag-green': item.status === 'ACTIVE', 'tag-blue': item.status === 'SCHEDULED' }">{{ delegationStatus[item.status] }}</text>
        </view>
        <view class="hint mt">{{ item.startDate }} 至 {{ item.endDate }}</view>
        <view class="break mt">{{ item.reason }}</view>
        <view v-if="item.revocable && !state.editing" class="revoke">
          <button class="btn btn-ghost-danger" :loading="state.pending === item.id" :disabled="busy" @tap="revoke(item.id)">撤销</button>
        </view>
      </view>
    </template>
  </view>
</template>

<style scoped>
.delegations { overflow-wrap: anywhere; }
.hint { color: var(--eas-ink-2); font-size: var(--eas-fs-xs); }
.controls { margin: 24rpx 8rpx 32rpx 0; }
.editor { padding-top: 8rpx; }
.card-title { border-bottom: 4rpx dashed var(--eas-rule); }
.dates, .actions { gap: 16rpx; }
.dates .picker-value { padding: 0 8rpx; justify-content: center; font-size: 28rpx; }
.textarea { height: 180rpx; }
.revoke { display: flex; margin-top: 20rpx; justify-content: flex-end; }
</style>
