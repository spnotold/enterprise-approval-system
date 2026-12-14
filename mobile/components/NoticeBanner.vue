<script setup lang="ts">
import { computed } from 'vue'
import { notice } from '@/stores/notice'

const props = defineProps<{ currentApplicationId?: number }>()
const banner = computed(() => notice.state.banner)
const action = computed(() => {
  const item = banner.value?.item
  if (!item?.applicationId) return '查看消息'
  return item.applicationId === props.currentApplicationId ? '标为已读' : '查看申请'
})
</script>

<template>
  <view v-if="banner" class="notice-banner" aria-live="polite" @tap.stop>
    <button class="notice-main" hover-class="pressed" hover-stay-time="60" @tap="notice.openBanner(currentApplicationId)">
      <view class="notice-title">{{ banner.item.title }}</view>
      <view class="notice-action">
        <text v-if="banner.count > 1">收到 {{ banner.count }} 条新消息，</text>{{ action }}
      </view>
    </button>
    <button class="notice-close" aria-label="关闭提醒" hover-class="pressed" hover-stay-time="60" @tap="notice.dismissBanner()">×</button>
  </view>
</template>

<style scoped>
.notice-banner {
  position: fixed;
  top: calc(var(--window-top, 0px) + 16rpx);
  left: 24rpx;
  right: 30rpx;
  z-index: 150;
  display: flex;
  align-items: center;
  background-color: var(--eas-ink);
  background-image: var(--eas-grain-deep);
  background-size: var(--eas-grain-size);
  background-blend-mode: multiply;
  border-radius: var(--eas-radius-panel);
  box-shadow: 6rpx 6rpx 0 var(--eas-ink-deep);
}
.notice-main, .notice-close {
  background: transparent;
  color: var(--eas-sheet);
  padding: 0;
  margin: 0;
  font-family: var(--eas-font-sans);
}
.notice-main::after, .notice-close::after { border: none; }
.notice-main {
  flex: 1;
  min-width: 0;
  padding: 18rpx 0 18rpx 28rpx;
  font-size: var(--eas-fs-sm);
  line-height: 1.45;
  text-align: left;
}
.notice-title {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  word-break: break-all;
}
.notice-action {
  margin-top: 4rpx;
  font-weight: 600;
  color: var(--eas-mustard);
  font-size: var(--eas-fs-note);
}
.notice-close {
  width: 88rpx;
  min-width: 44px;
  min-height: 44px;
  line-height: 88rpx;
  font-size: var(--eas-fs-lg);
}
.pressed { transform: translateY(3rpx); color: var(--eas-mustard); }
</style>
