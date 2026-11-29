<template>
  <div class="export-progress" role="status" aria-live="polite">
    <span class="export-progress-spinner"></span>
    <span class="export-progress-text">{{ message }}</span>
    <span class="export-progress-track"><span class="export-progress-bar"></span></span>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps<{
  rows?: number;
  seconds?: number;
  phase?: string;
  /** 纯前端导出：没有服务端批次进度 */
  clientSide?: boolean;
}>();

const { t } = useI18n();

const message = computed(() => {
  const rows = props.rows || 0;
  const seconds = props.seconds || 0;
  if (props.clientSide) return t('common.exportingClient', { seconds });
  if (props.phase === 'writing') return t('common.exportingWriting', { rows, seconds });
  return t('common.exportingProgress', { rows, seconds });
});
</script>

<style scoped>
.export-progress {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  margin: 6px 0;
  border: 1px solid var(--export-progress-border, rgba(13, 110, 253, 0.25));
  border-radius: 4px;
  background: var(--export-progress-bg, rgba(13, 110, 253, 0.06));
  color: var(--export-progress-color, inherit);
  font-size: 12px;
}

.export-progress-spinner {
  width: 12px;
  height: 12px;
  flex: none;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: export-progress-spin 0.8s linear infinite;
}

.export-progress-text {
  white-space: nowrap;
}

.export-progress-track {
  flex: 1;
  min-width: 60px;
  height: 4px;
  overflow: hidden;
  border-radius: 2px;
  background: rgba(127, 127, 127, 0.25);
}

.export-progress-bar {
  display: block;
  width: 35%;
  height: 100%;
  border-radius: 2px;
  background: #0d6efd;
  animation: export-progress-slide 1.2s ease-in-out infinite;
}

@keyframes export-progress-spin {
  to { transform: rotate(360deg); }
}

@keyframes export-progress-slide {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(300%); }
}
</style>
