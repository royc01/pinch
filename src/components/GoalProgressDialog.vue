<template>
  <Teleport to="body">
    <div class="goal-record-overlay" @click.self="close" @keydown.esc.stop.prevent="close">
      <section ref="dialogRef" class="goal-record-dialog" role="dialog" aria-modal="true" aria-labelledby="goal-record-title" tabindex="-1" @keydown.tab="trapFocus">
        <header>
          <div><h3 id="goal-record-title">{{ goalName }}</h3><small>{{ t('goalPanel.progressHistory') }}</small></div>
          <button type="button" :aria-label="t('common.close')" @click="close">×</button>
        </header>
        <form @submit.prevent="submit">
          <div class="goal-record-fields">
            <label>{{ t('goalPanel.progressInput') }}{{ unit ? ` (${unit})` : '' }}
              <input ref="valueRef" v-model="value" type="number" step="any" required :disabled="busy || blocked">
            </label>
            <label>{{ t('goalPanel.recordDate') }}
              <input v-model="date" type="date" :max="today" required :disabled="busy || blocked">
            </label>
          </div>
          <label>{{ t('goalPanel.recordNote') }}
            <textarea v-model="note" rows="2" maxlength="2000" :placeholder="t('goalPanel.recordNotePlaceholder')" :disabled="busy || blocked"></textarea>
          </label>
          <small v-if="focus">{{ t('goalPanel.focusRecordHint') }}</small>
          <div v-if="validationError || error" class="goal-record-error" role="alert">
            {{ validationError || error }}
            <button v-if="error && blocked" type="button" :disabled="busy" @click="emit('retry')">{{ t('goalPanel.retry') }}</button>
          </div>
          <div class="goal-record-form-actions">
            <button v-if="editingId" type="button" :disabled="busy || blocked" @click="resetForm">{{ t('common.cancel') }}</button>
            <button type="submit" class="primary" :disabled="busy || blocked">{{ busy ? t('goalPanel.saving') : editingId ? t('common.save') : t('goalPanel.recordProgress') }}</button>
          </div>
        </form>
        <div class="goal-record-history-heading">{{ t('goalPanel.progressHistory') }} ({{ records.length }})</div>
        <div v-if="records.length === 0" class="goal-record-empty">{{ t('goalPanel.emptyHistory') }}</div>
        <ul v-else class="goal-record-history">
          <li v-for="record in sortedRecords" :key="record.id" :class="{ editing: record.id === editingId }">
            <div class="goal-record-detail">
              <div><time>{{ record.date }}</time><strong>{{ record.value > 0 ? '+' : '' }}{{ formatGoalValue(record.value) }} {{ unit }}</strong></div>
              <p v-if="record.note">{{ record.note }}</p>
              <small v-if="record.source">{{ t('goalPanel.linkedTaskRecord') }}: {{ record.source }}</small>
            </div>
            <div class="goal-record-actions">
              <button type="button" :disabled="busy || blocked" @click="edit(record)">{{ t('goalPanel.editRecord') }}</button>
              <button type="button" :disabled="busy || blocked" @click="emit('remove', record.id)">{{ t('goalPanel.undoProgress') }}</button>
            </div>
          </li>
        </ul>
      </section>
    </div>
  </Teleport>
</template>

<script lang="ts">
export interface GoalProgressRecord {
  id: string;
  date: string;
  value: number;
  createdAt: string;
  note?: string;
  source?: string;
}
export interface GoalProgressSubmission { entryId?: string; value: number; date: string; note: string }
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { useI18n } from '@/composables/useI18n';
import { formatGoalValue, goalDateKey, isGoalProgressDate } from '@/utils/goalProgressValues';

const props = defineProps<{ goalName: string; unit: string; focus: boolean; records: GoalProgressRecord[]; busy: boolean; blocked: boolean; error: string }>();
const emit = defineEmits<{ save: [submission: GoalProgressSubmission]; remove: [id: string]; retry: []; close: [] }>();
const { t } = useI18n();
const value = ref('');
const date = ref(goalDateKey());
const note = ref('');
const editingId = ref('');
const validationError = ref('');
const dialogRef = ref<HTMLElement | null>(null);
const valueRef = ref<HTMLInputElement | null>(null);
const today = goalDateKey();
const sortedRecords = computed(() => [...props.records].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)));
let previousFocus: HTMLElement | null = null;

function resetForm() {
  value.value = '';
  date.value = goalDateKey();
  note.value = '';
  editingId.value = '';
  validationError.value = '';
}
function edit(record: GoalProgressRecord) {
  editingId.value = record.id;
  value.value = String(record.value);
  date.value = record.date;
  note.value = record.note || '';
  validationError.value = '';
  void nextTick(() => valueRef.value?.focus());
}
function submit() {
  if (props.busy || props.blocked) return;
  const amount = Number(value.value);
  const previous = props.records.find(record => record.id === editingId.value);
  if (!Number.isFinite(amount) || amount === 0 || (amount < 0 && (!previous || previous.value >= 0))) {
    validationError.value = t('goalPanel.invalidProgress');
    return;
  }
  if (!isGoalProgressDate(date.value) || date.value > goalDateKey()) {
    validationError.value = t('goalPanel.invalidDate');
    return;
  }
  validationError.value = '';
  emit('save', { entryId: editingId.value || undefined, value: amount, date: date.value, note: note.value.trim() });
}
function close() { if (!props.busy) emit('close'); }
function trapFocus(event: KeyboardEvent) {
  const elements = Array.from(dialogRef.value?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled)') || []);
  const first = elements[0];
  const last = elements[elements.length - 1];
  if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.value)) {
    event.preventDefault(); last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault(); first?.focus();
  }
}
onMounted(() => { previousFocus = document.activeElement as HTMLElement; valueRef.value?.focus(); });
onUnmounted(() => previousFocus?.focus());
defineExpose({ resetForm });
</script>

<style scoped>
.goal-record-overlay { position: fixed; inset: 0; z-index: 10000; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgb(0 0 0 / .35); }
.goal-record-dialog { width: 540px; max-width: 100%; max-height: 85vh; overflow-y: auto; padding: 20px; border-radius: 16px; box-sizing: border-box; color: var(--b3-theme-on-background); background: var(--b3-theme-background); box-shadow: 0 16px 48px rgb(0 0 0 / .2); }
header, .goal-record-form-actions, .goal-record-actions, .goal-record-detail > div { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
h3 { margin: 0 0 4px; font-size: 16px; }
small, time, .goal-record-empty { color: var(--b3-theme-on-surface-light); font-size: 12px; }
form { margin-top: 16px; }
label { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; font-size: 12px; }
.goal-record-fields { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
input, textarea { box-sizing: border-box; width: 100%; padding: 8px; border: 1px solid var(--b3-border-color); border-radius: 8px; background: var(--b3-theme-surface); color: inherit; font: inherit; }
button { padding: 6px 10px; border: 0; border-radius: 8px; background: var(--b3-list-hover); color: inherit; font: inherit; font-size: 12px; cursor: pointer; }
button.primary { background: #2a936a; color: white; }
button:disabled { opacity: .5; cursor: default; }
.goal-record-form-actions { justify-content: flex-end; margin-top: 12px; }
.goal-record-error { padding: 8px; margin-top: 8px; color: var(--b3-theme-error); font-size: 12px; }
.goal-record-history-heading { margin: 20px 0 10px; font-size: 13px; font-weight: 600; }
.goal-record-history { list-style: none; margin: 0; padding: 0; }
.goal-record-history li { display: flex; justify-content: space-between; gap: 12px; padding: 12px 0; border-top: 1px solid var(--b3-border-color); }
.goal-record-history li.editing { background: var(--b3-list-hover); }
.goal-record-detail { flex: 1; min-width: 0; }
.goal-record-detail p { margin: 6px 0; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
.goal-record-actions { flex-wrap: wrap; align-self: flex-start; justify-content: flex-end; }
@media (max-width: 480px) { .goal-record-fields { grid-template-columns: 1fr; gap: 0; } .goal-record-history li { flex-direction: column; } }
</style>
