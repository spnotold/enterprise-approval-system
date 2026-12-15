<script setup lang="ts">
// 审批：申请摘要与签批栏 + 底部“驳回 / 同意”双按钮；同意在面板里滑动确认
import NoticeBanner from '@/components/NoticeBanner.vue'
import { computed, ref } from 'vue'
import { onLoad, onPullDownRefresh, onUnload } from '@dcloudio/uni-app'
import { api } from '@/lib/api'
import { toApiError } from '@/lib/http'
import type { ActionResult, ApplicationDetail } from '@/lib/types'
import ApproveSheet from '@/components/ApproveSheet.vue'
import EmptyState from '@/components/EmptyState.vue'
import AppDetailBody from '@/components/detail/AppDetailBody.vue'
import { requireLogin } from '@/stores/auth'
import { NOTICE_EVENT, type IncomingNotice } from '@/stores/notice'
import { approvalResultText } from '@/utils/labels'
import { hideLoading, loading, showError, toast } from '@/utils/feedback'

const appId = ref(0)
const taskId = ref<number | null>(null)
const detail = ref<ApplicationDetail | null>(null)
const notFound = ref(false)
const done = ref(false)
const sheet = ref<{ visible: boolean; mode: 'approve' | 'reject' }>({ visible: false, mode: 'approve' })
/** 本次同意 / 驳回的节点：刷新后该签批格落章（只播一次） */
const stampSeq = ref<number | null>(null)
let navigationTimer: ReturnType<typeof setTimeout> | undefined
let unloaded = false
let loadRequest = 0
let handledSeq: number | null = null
let page: ReturnType<typeof getCurrentPages>[number] | undefined

/** 当前用户在本单上仍有待处理的待办 */
const myTask = computed(() => done.value ? null : detail.value?.myTaskId ?? null)
const canApprove = computed(() => !!detail.value?.allowedActions.includes('APPROVE'))
const canReject = computed(() => !!detail.value?.allowedActions.includes('REJECT'))

async function load(silent = false): Promise<void> {
  const request = ++loadRequest
  if (!silent) loading()
  try {
    const d = await api.applications.detail(appId.value)
    if (request !== loadRequest || unloaded) return
    detail.value = d
    notFound.value = false
  } catch (err) {
    if (request !== loadRequest || unloaded) return
    const e = toApiError(err)
    if (e.code === 40401 || e.httpStatus === 404) {
      notFound.value = true
      detail.value = null
      sheet.value.visible = false
    } else showError(e)
  } finally {
    if (!silent) hideLoading()
    uni.stopPullDownRefresh()
  }
}

function open(mode: 'approve' | 'reject'): void {
  handledSeq = detail.value?.currentNodeSeq ?? null
  sheet.value = { visible: true, mode }
}

function onDone(r: ActionResult): void {
  if (unloaded) return
  sheet.value.visible = false
  done.value = true
  stampSeq.value = handledSeq
  uni.$emit('eas:app-changed', appId.value)
  toast(approvalResultText(r, handledSeq), 'none')
  void load(true)
  const pages = getCurrentPages()
  if (!page || pages[pages.length - 1] !== page) return
  clearTimeout(navigationTimer)
  navigationTimer = setTimeout(() => {
    const current = getCurrentPages()
    if (current[current.length - 1] === page) {
      uni.navigateBack({ fail: () => uni.switchTab({ url: '/pages/task/list' }) })
    }
  }, 1500)
}

const onNotice = (items: IncomingNotice[]) => {
  if (items.some((i) => i.applicationId === appId.value)) void load(true)
}

onLoad(async (q) => {
  const pages = getCurrentPages()
  page = pages[pages.length - 1]
  appId.value = Number(q?.id)
  taskId.value = q?.taskId ? Number(q.taskId) : null
  if (!(await requireLogin())) return
  if (!appId.value) {
    notFound.value = true
    return
  }
  uni.$on(NOTICE_EVENT, onNotice)
  await load()
})

onUnload(() => {
  // 手动离开后不再执行审批成功的延时返回
  unloaded = true
  clearTimeout(navigationTimer)
  uni.$off(NOTICE_EVENT, onNotice)
})
onPullDownRefresh(() => void load(true))
</script>

<template>
  <view class="page" :class="{ 'page--bar': !!myTask }">
    <NoticeBanner :current-application-id="appId" />
    <EmptyState v-if="notFound" kind="none" text="无权查看或申请已不存在" />
    <template v-else-if="detail">
      <view v-if="!done && !myTask" class="banner banner-warning">该待办已处理或已失效，当前无需你审批。</view>
      <view v-else-if="myTask && taskId && myTask !== taskId" class="banner banner-warning">原待办已失效，当前是这张申请上的另一项待办，请核对审批节点。</view>
      <AppDetailBody :detail="detail" :stamp-seq="stampSeq" />
    </template>

    <view v-if="detail && myTask" class="bottom-bar">
      <button class="btn btn-ghost-danger" :disabled="!canReject" @tap="open('reject')">驳回</button>
      <button class="btn btn-primary" :disabled="!canApprove" @tap="open('approve')">同意</button>
    </view>

    <ApproveSheet
      :visible="sheet.visible"
      :mode="sheet.mode"
      :task-id="myTask"
      :app-version="detail?.version ?? null"
      @close="sheet.visible = false"
      @done="onDone"
      @refresh="load()"
    />
  </view>
</template>
