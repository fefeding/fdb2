<template>
  <Teleport to="body">
    <div v-if="paletteState.visible" class="cp-overlay" @mousedown.self="closePalette">
      <div class="cp-panel" role="dialog" :aria-label="t('commandPalette.title')">
        <div class="cp-input-row">
          <i class="bi bi-search"></i>
          <input
            ref="inputEl"
            v-model="paletteState.query"
            :placeholder="placeholder"
            spellcheck="false"
            @keydown.down.prevent="move(1)"
            @keydown.up.prevent="move(-1)"
            @keydown.enter.prevent="runSelected"
          />
          <button v-if="paletteState.mode !== 'root'" class="cp-back" :title="t('commandPalette.back')" @click="openPalette()">
            <i class="bi bi-arrow-left"></i>
          </button>
          <kbd>ESC</kbd>
        </div>
        <div class="cp-list">
          <div v-if="paletteState.loading" class="cp-empty">
            <i class="bi bi-hourglass-split"></i> {{ t('commandPalette.loading') }}
          </div>
          <button
            v-for="(command, index) in filtered"
            :key="command.id"
            class="cp-item"
            :class="{ active: index === paletteState.selected }"
            @mouseenter="paletteState.selected = index"
            @click="runPaletteCommand(command)"
          >
            <i :class="command.icon || 'bi bi-command'" class="cp-icon"></i>
            <span class="cp-title">{{ command.title }}</span>
            <span class="cp-subtitle" v-if="command.subtitle">{{ command.subtitle }}</span>
            <span class="cp-category" v-if="command.category">{{ command.category }}</span>
          </button>
          <div v-if="!filtered.length && !paletteState.loading" class="cp-empty">
            <i class="bi bi-search"></i> {{ t('commandPalette.noResults') }}
          </div>
        </div>
        <div class="cp-footer">
          <span>↑↓ {{ t('commandPalette.navigate') }}</span>
          <span>↵ {{ t('commandPalette.run') }}</span>
          <span>{{ t('commandPalette.shortcut') }}</span>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script lang="ts" setup>
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  paletteState,
  closePalette,
  openPalette,
  runPaletteCommand,
  movePaletteSelection
} from './index';

const { t } = useI18n();
const inputEl = ref<HTMLInputElement>();

const placeholder = computed(() => {
  if (paletteState.mode === 'connections') return t('commandPalette.searchConnection');
  if (paletteState.mode === 'tables') return t('commandPalette.searchTable');
  return t('commandPalette.search');
});

const filtered = computed(() => {
  const terms = paletteState.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return paletteState.commands
    .filter((command) => {
      const haystack = `${command.title} ${command.subtitle || ''} ${command.category || ''} ${command.id}`.toLowerCase();
      return terms.every((term) => haystack.includes(term));
    })
    .slice(0, 100);
});

watch(filtered, (list) => {
  if (paletteState.selected >= list.length) paletteState.selected = 0;
});

watch(() => paletteState.visible, async (visible) => {
  if (visible) {
    await nextTick();
    inputEl.value?.focus();
  }
});

function move(delta: number) {
  movePaletteSelection(delta, filtered.value.length);
}

function runSelected() {
  const command = filtered.value[paletteState.selected];
  if (command) void runPaletteCommand(command);
}
</script>

<style scoped>
.cp-overlay {
  position: fixed;
  inset: 0;
  z-index: 10001;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding-top: 12vh;
}

.cp-panel {
  width: min(620px, 92vw);
  max-height: 70vh;
  display: flex;
  flex-direction: column;
  background: var(--db-surface, #1e1e1e);
  color: var(--db-dark-color, #d4d4d4);
  border: 1px solid var(--db-border-gray, #454545);
  border-radius: 10px;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.4);
  overflow: hidden;
}

.cp-input-row {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.75rem 1rem;
  border-bottom: 1px solid var(--db-border-gray, #454545);
}

.cp-input-row > i {
  color: var(--db-darker-color, #9d9d9d);
}

.cp-input-row input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: inherit;
  font-size: 0.95rem;
}

.cp-back {
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  padding: 0.1rem 0.35rem;
}

.cp-input-row kbd {
  font-size: 0.65rem;
  border: 1px solid var(--db-border-gray, #454545);
  border-radius: 3px;
  padding: 0.1rem 0.3rem;
  color: var(--db-darker-color, #9d9d9d);
}

.cp-list {
  overflow: auto;
  padding: 0.4rem;
}

.cp-item {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  width: 100%;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  text-align: left;
  padding: 0.5rem 0.6rem;
  cursor: pointer;
  font-size: 0.85rem;
}

.cp-item.active {
  background: var(--db-bg-soft, rgba(255, 255, 255, 0.08));
  color: var(--db-accent-color, #0d6efd);
}

.cp-icon {
  flex: none;
  width: 1.2rem;
  text-align: center;
}

.cp-title {
  font-weight: 600;
  white-space: nowrap;
}

.cp-subtitle {
  color: var(--db-darker-color, #9d9d9d);
  font-size: 0.75rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cp-category {
  margin-left: auto;
  flex: none;
  font-size: 0.68rem;
  color: var(--db-darker-color, #9d9d9d);
  border: 1px solid var(--db-border-gray, #454545);
  border-radius: 999px;
  padding: 0.05rem 0.4rem;
}

.cp-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  padding: 1.5rem;
  font-size: 0.85rem;
  color: var(--db-darker-color, #9d9d9d);
}

.cp-footer {
  display: flex;
  gap: 1rem;
  padding: 0.45rem 1rem;
  border-top: 1px solid var(--db-border-gray, #454545);
  font-size: 0.68rem;
  color: var(--db-darker-color, #9d9d9d);
}

.cp-footer span:last-child {
  margin-left: auto;
}
</style>
