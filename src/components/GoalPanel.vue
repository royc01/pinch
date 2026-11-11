<template>
  <div v-if="show" ref="goalPagePanelRef" class="goal-page-panel">
    <div class="goal-page-header">
      <div class="goal-page-header-content">
        <div class="goal-page-title">{{ t('goalPanel.title') }}</div>
        <div class="goal-page-header-actions">
          <button type="button" class="goal-manage-btn" @click="emit('open-task-scope', 'goals')">{{ t('goalManager.title') }}</button>
          <button type="button" class="icon-button" :aria-label="t('common.close')" @click="emit('close')"><Icon name="close" width="16" height="16" class="icon" /></button>
        </div>
      </div>
    </div>
    <div class="goal-section">
      <div v-if="goalsError || progressError" class="goal-feedback is-error" role="alert">
        {{ progressError || goalsError }}
        <button type="button" :disabled="busy" @click="retry">{{ t('goalPanel.retry') }}</button>
        <button v-if="failedOperation" type="button" :disabled="busy" @click="discardRetry">{{ t('common.cancel') }}</button>
      </div>
      <div v-if="goalsLoading && !goalItems.length" class="goal-empty">{{ t('goalPanel.loading') }}</div>
      <div v-else-if="!goalItems.length && !goalsError" class="goal-empty">{{ t('goalManager.emptyGoals') }}</div>
      <div v-if="goalItems.length" class="goal-list">
        <div class="goal-status-tabs" :aria-label="t('goalPanel.statusTabs')">
          <button v-for="status in statuses" :key="status" type="button" :class="{ active: statusFilter === status }" :aria-pressed="statusFilter === status" @click="statusFilter = status">{{ t(statusKeys[status]) }} <span>{{ statusCounts[status] }}</span></button>
        </div>
        <div v-if="!visibleGoalItems.length" class="goal-empty">{{ t('goalPanel.emptyFiltered') }}</div>
        <article v-for="goal in visibleGoalItems" :key="goal.id" class="goal-card" :class="{ 'is-completed': goal.status === 'completed', 'is-highlighted': goal.id === highlightGoalId }" :data-goal-id="goal.id">
          <div class="goal-card-head">
            <div class="goal-card-main">
              <div class="goal-card-title-row">
                <EmojiIcon class="goal-card-flag" :value="goal.emoji" fallback="🎯" aria-hidden="true" />
                <button type="button" class="goal-card-title goal-title-button" @click="openGoal(goal)">{{ goal.name }}</button>
                <span v-if="goal.paused" class="goal-state-chip muted">{{ t('goalPanel.statusPaused') }}</span>
                <span v-else-if="goal.status === 'completed'" class="goal-state-chip success">{{ t('taskManager.statusCompleted') }}</span>
                <span v-else-if="!isQuantityGoal(goal) && !goal.scopeCount" class="goal-state-chip muted">{{ t('goalPanel.noScopeSelected') }}</span>
                <div class="goal-card-actions">
                  <button v-if="goal.progressMode === 'focus' && !goal.derivedFromSubgoals" type="button" :disabled="mutationBlocked || isGoalPaused(goal)" @click="startGoalFocus(goal)">{{ t('goalPanel.startFocus') }}</button>
                  <button v-if="goal.progressMode === 'habit' && !goal.derivedFromSubgoals" type="button" @click="openHabit(goal)">{{ t('goalPanel.openHabit') }}</button>
                  <button v-else-if="isQuantityGoal(goal) && !goal.derivedFromSubgoals" type="button" @click="openRecords(goal)">{{ t('goalPanel.progressHistory') }} / {{ t('goalPanel.backfill') }}</button>
                  <button type="button" :disabled="mutationBlocked" @click="toggleGoalPaused(goal)">{{ isGoalPaused(goal) ? t('goalPanel.resume') : t('goalPanel.pause') }}</button>
                </div>
              </div>
              <div class="goal-card-meta">
                <span v-if="!isQuantityGoal(goal) || goal.scopeCount">{{ goal.documentSummary }}</span>
                <span v-if="goal.dueDate" class="goal-due-date-info" :class="{ 'is-overdue': isGoalOverdue(goal) }">{{ t(isGoalOverdue(goal) ? 'goalPanel.overduePrefix' : 'goalPanel.duePrefix') }} {{ goal.dueDate }}</span>
                <span v-if="isQuantityGoal(goal)" class="goal-today-progress">{{ t('goalPanel.todayProgress') }} {{ (goal.todayProgress || 0) >= 0 ? '+' : '' }}{{ formatGoalValue(goal.todayProgress) }} {{ goalUnit(goal) }}</span>
              </div>
            </div>
            <button
              v-if="getGoalTasks(goal).length"
              type="button"
              class="goal-tasks-toggle ariaLabel"
              :class="{ expanded: expandedGoalTaskListIds.has(goal.id) }"
              :aria-label="t(expandedGoalTaskListIds.has(goal.id) ? 'goalPanel.collapseTasks' : 'goalPanel.expandTasks')"
              :aria-expanded="expandedGoalTaskListIds.has(goal.id)"
              :aria-controls="`goal-task-list-${goal.id}`"
              @click.stop="toggleGoalTasks(goal.id)"
            ><Icon name="chevronRight" width="16" height="16" aria-hidden="true" /></button>
          </div>
          <div class="goal-progress">
            <div class="goal-progress-row">
              <div class="goal-progress-bar ariaLabel" role="progressbar" :aria-label="goalProgressBarHint(goal) || goal.name" :aria-valuenow="goal.progressPercent" aria-valuemin="0" aria-valuemax="100"><span :style="{ width: `${goal.progressPercent}%` }"></span></div>
              <div class="goal-card-count">{{ goalValueLabel(goal) }}</div>
              <div v-if="goal.progressMode === 'manual' && !goal.derivedFromSubgoals" class="goal-progress-actions">
                <button type="button" class="goal-progress-adjust ariaLabel" :aria-label="t('goalPanel.decreaseProgress')" :disabled="manualAdjustmentBlocked || isGoalPaused(goal) || (goal.progressCurrent || 0) < 1" @click="adjustManualProgress(goal, -1)">−</button>
                <button type="button" class="goal-progress-adjust is-primary ariaLabel" :aria-label="t('goalPanel.increaseProgress')" :disabled="manualAdjustmentBlocked || isGoalPaused(goal)" @click="adjustManualProgress(goal, 1)">+</button>
              </div>
            </div>
            <div v-if="(!goal.derivedFromSubgoals || goal.status === 'completed') && !(goal.progressMode === 'manual' && goal.status !== 'completed')" class="goal-progress-text">{{ describeGoalProgress(goal) }}</div>
          </div>
          <div v-if="goal.subgoals?.length" class="goal-subgoal-list">
            <div v-for="child in goal.subgoals || []" :key="child.id" class="goal-subgoal-card" :class="{ 'is-completed': child.status === 'completed' }">
              <div class="goal-subgoal-head">
                <button type="button" class="goal-subgoal-name" @click="openGoal(child)">
                  <EmojiIcon class="goal-card-flag" :value="child.emoji" fallback="📖" aria-hidden="true" />
                  <span>{{ child.name }}</span>
                </button>
                <div class="goal-subgoal-actions">
                  <button v-if="child.progressMode === 'focus'" type="button" :disabled="mutationBlocked || isGoalPaused(child)" @click="startGoalFocus(child)">{{ t('goalPanel.startFocus') }}</button>
                  <button v-if="child.progressMode === 'habit'" type="button" @click="openHabit(child)">{{ t('goalPanel.openHabit') }}</button>
                  <button v-else-if="isQuantityGoal(child)" type="button" @click="openRecords(child)">{{ t('goalPanel.progressHistory') }}</button>
                  <button type="button" :disabled="mutationBlocked || !!goal.paused" @click="toggleGoalPaused(child)">{{ child.paused ? t('goalPanel.resume') : t('goalPanel.pause') }}</button>
                </div>
                <button
                  v-if="getGoalTasks(child).length"
                  type="button"
                  class="goal-tasks-toggle ariaLabel"
                  :class="{ expanded: expandedGoalTaskListIds.has(child.id) }"
                  :aria-label="t(expandedGoalTaskListIds.has(child.id) ? 'goalPanel.collapseTasks' : 'goalPanel.expandTasks')"
                  :aria-expanded="expandedGoalTaskListIds.has(child.id)"
                  :aria-controls="`goal-task-list-${child.id}`"
                  @click.stop="toggleGoalTasks(child.id)"
                ><Icon name="chevronRight" width="16" height="16" aria-hidden="true" /></button>
              </div>
              <div class="goal-progress-row">
                <div class="goal-progress-bar ariaLabel" role="progressbar" :aria-label="goalProgressBarHint(child) || child.name" :aria-valuenow="child.progressPercent" aria-valuemin="0" aria-valuemax="100"><span :style="{ width: `${child.progressPercent}%` }"></span></div>
                <div class="goal-card-count">{{ goalValueLabel(child) }}</div>
                <div v-if="child.progressMode === 'manual'" class="goal-progress-actions">
                  <button type="button" class="goal-progress-adjust ariaLabel" :aria-label="t('goalPanel.decreaseProgress')" :disabled="manualAdjustmentBlocked || isGoalPaused(child) || (child.progressCurrent || 0) < 1" @click="adjustManualProgress(child, -1)">−</button>
                  <button type="button" class="goal-progress-adjust is-primary ariaLabel" :aria-label="t('goalPanel.increaseProgress')" :disabled="manualAdjustmentBlocked || isGoalPaused(child)" @click="adjustManualProgress(child, 1)">+</button>
                </div>
              </div>
              <div v-if="expandedGoalTaskListIds.has(child.id) && getGoalTasks(child).length" :id="`goal-task-list-${child.id}`" class="goal-task-list">
                <TaskCard
                  v-for="task in getGoalTasks(child)"
                  :key="task.id"
                  :task="task"
                  :completed="isCompletedTaskStatus(task.status)"
                  variant="sidebar"
                  :goals="[child]"
                  :selected-goal-ids="[child.id]"
                  :draggable="false"
                  :expanded="expandedGoalTaskIds.has(task.id)"
                  :show-subtasks="expandedGoalTaskIds.has(task.id)"
                  :show-open-content="true"
                  :show-description="false"
                  :disable-status-toggle="pendingGoalTaskIds.has(task.id) || task.isVirtual === true"
                  :disable-context-menu="true"
                  :disable-description-context-menu="true"
                  :title-tooltip="t('taskManager.clickEditTask')"
                  @card-click="openGoalTask"
                  @open-content="openGoalTask"
                  @start-focus="startGoalTaskFocus"
                  @toggle-status="toggleGoalTaskStatus"
                  @toggle-expand="toggleGoalTaskExpanded"
                  @subtask-open="openGoalSubtask"
                  @subtask-toggle="toggleGoalSubtaskStatus"
                />
              </div>
            </div>
          </div>
          <div v-if="expandedGoalTaskListIds.has(goal.id) && getGoalTasks(goal).length" :id="`goal-task-list-${goal.id}`" class="goal-task-list">
            <TaskCard
              v-for="task in getGoalTasks(goal)"
              :key="task.id"
              :task="task"
              :completed="isCompletedTaskStatus(task.status)"
              variant="sidebar"
              :goals="goalItems"
              :selected-goal-ids="[goal.id]"
              :draggable="false"
              :expanded="expandedGoalTaskIds.has(task.id)"
              :show-subtasks="expandedGoalTaskIds.has(task.id)"
              :show-open-content="true"
              :show-description="false"
              :disable-status-toggle="pendingGoalTaskIds.has(task.id) || task.isVirtual === true"
              :disable-context-menu="true"
              :disable-description-context-menu="true"
              :title-tooltip="t('taskManager.clickEditTask')"
              @card-click="openGoalTask"
              @open-content="openGoalTask"
              @start-focus="startGoalTaskFocus"
              @toggle-status="toggleGoalTaskStatus"
              @toggle-expand="toggleGoalTaskExpanded"
              @subtask-open="openGoalSubtask"
              @subtask-toggle="toggleGoalSubtaskStatus"
            />
          </div>
        </article>
      </div>
    </div>
    <GoalProgressDialog v-if="selectedGoal" ref="recordDialogRef" :goal-name="selectedGoal.name" :unit="goalUnit(selectedGoal)" :focus="selectedGoal.progressMode === 'focus'" :records="selectedRecords" :busy="busy" :blocked="!!failedOperation" :error="progressError" @save="saveRecord" @remove="removeSelectedRecord" @retry="retry" @close="selectedGoalId = ''" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { addFocusSession, deleteFocusSessionRecord, editFocusSessionRecord, getFocusTimerData, openBlockById, type SubTask, type Task } from '@/api';
import EmojiIcon from '@/components/EmojiIcon.vue';
import GoalProgressDialog, { type GoalProgressRecord, type GoalProgressSubmission } from '@/components/GoalProgressDialog.vue';
import TaskCard from '@/components/TaskCard.vue';
import { useGoals, type GoalListItem } from '@/composables/useGoals';
import { useUserSettings } from '@/composables/useUserSettings';
import { mutateGoalProgress, type GoalProgressEntry } from '@/goalRepository';
import { openTaskViewByRequest } from '@/main';
import { buildGoalDocumentSource } from '@/utils/documentGroupSource';
import { eventBus, Events } from '@/utils/eventBus';
import { formatGoalValue, goalDateKey, goalDisplayUnit, goalFocusSessions, goalFocusUnitMinutes, isGoalProgressDate } from '@/utils/goalProgressValues';
import { isTaskDirectGoalMember } from '@/utils/goalTaskMembership';
import { createTaskFocusTarget } from '@/utils/focusTimerTarget';
import { updateTaskMarkdown } from '@/utils/taskHelpers';
import { isCompletedTaskStatus } from '@/utils/taskStatus';
import { hasVisibleTaskTitle } from '@/utils/taskVisibility';
import Icon from './Icon.vue';
import { useI18n } from '@/composables/useI18n';

const props = withDefaults(defineProps<{ show: boolean; highlightGoalId?: string }>(), { highlightGoalId: '' });
const emit = defineEmits<{ close: []; 'open-task-scope': [initialTab: 'goals'] }>();
const { t } = useI18n();
const { data: userSettings, loadSettings, updateSettings } = useUserSettings();
const { goalItems, goalTasks, focusSessionRecords, goalsLoading, goalsError, loadGoalsData, refreshGoalProgress } = useGoals();
type GoalStatusFilter = 'active' | 'completed' | 'paused';
const statuses: GoalStatusFilter[] = ['active', 'completed', 'paused'];
const statusKeys = { active: 'goalPanel.statusActive', completed: 'goalPanel.statusCompleted', paused: 'goalPanel.statusPaused' };
const statusFilter = ref<GoalStatusFilter>('active');
const goalStatus = (goal: GoalListItem): GoalStatusFilter => goal.paused ? 'paused' : goal.status === 'completed' ? 'completed' : 'active';
const displayedGoalItems = computed(() => goalItems.value.map(withPendingManualProgress));
const visibleGoalItems = computed(() => displayedGoalItems.value.filter(goal => goalStatus(goal) === statusFilter.value));
const statusCounts = computed(() => Object.fromEntries(statuses.map(status => [status, goalItems.value.filter(goal => goalStatus(goal) === status).length])) as Record<GoalStatusFilter, number>);
const busy = ref(false);
const progressError = ref('');
const failedOperation = ref<ProgressOperation | null>(null);
const manualProgressQueue = ref<ManualProgressOperation[]>([]);
const drainingManualProgress = ref(false);
const mutationBlocked = computed(() => busy.value || drainingManualProgress.value || !!failedOperation.value);
const manualAdjustmentBlocked = computed(() => !!failedOperation.value || (busy.value && !drainingManualProgress.value));
const goalPagePanelRef = ref<HTMLElement | null>(null);
const selectedGoalId = ref('');
const pendingGoalTaskIds = ref(new Set<string>());
const expandedGoalTaskIds = ref(new Set<string>());
const expandedGoalTaskListIds = computed(() => new Set(userSettings.sidebar.expandedGoalTaskListIds || []));

async function toggleGoalTasks(goalId: string): Promise<void> {
  await loadSettings();
  const expanded = new Set(expandedGoalTaskListIds.value);
  if (expanded.has(goalId)) expanded.delete(goalId);
  else expanded.add(goalId);
  await updateSettings('sidebar', { expandedGoalTaskListIds: [...expanded] });
}

watch(() => props.show, (show) => {
  if (show) void loadSettings();
}, { immediate: true });

function findGoal(items: GoalListItem[], id: string): GoalListItem | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    const child = findGoal(item.subgoals || [], id);
    if (child) return child;
  }
  return undefined;
}
const selectedGoal = computed(() => findGoal(goalItems.value, selectedGoalId.value));
const recordDialogRef = ref<InstanceType<typeof GoalProgressDialog> | null>(null);
const selectedRecords = computed<GoalProgressRecord[]>(() => {
  const goal = selectedGoal.value;
  if (!goal) return [];
  if (goal.progressMode === 'manual') return goal.progressEntries || [];
  return goalFocusSessions(goal, goalTasks.value, focusSessionRecords.value).map(record => ({
    id: record.id, date: record.date, value: record.minutes / goalFocusUnitMinutes(goal),
    note: record.note, createdAt: new Date(record.timestamp).toISOString(),
    source: record.targetType === 'task' ? record.targetName || record.targetId : undefined
  }));
});

function getGoalTasks(goal: GoalListItem): Task[] {
  const seen = new Set<string>();
  return goalTasks.value.filter((task) => {
    if (!hasVisibleTaskTitle(task.title) || seen.has(task.id) || !isTaskDirectGoalMember(goal, task)) {
      return false;
    }
    seen.add(task.id);
    return true;
  }).sort((left, right) => Number(isCompletedTaskStatus(left.status)) - Number(isCompletedTaskStatus(right.status)));
}

function openGoalTask(task: Task): void {
  if (task.type !== 'block' || !task.blockId) {
    return;
  }
  void openBlockById(task.blockId);
}

function toggleGoalTaskExpanded(task: Task): void {
  const expanded = new Set(expandedGoalTaskIds.value);
  if (expanded.has(task.id)) expanded.delete(task.id);
  else expanded.add(task.id);
  expandedGoalTaskIds.value = expanded;
}

function openGoalSubtask(_task: Task, subtask: SubTask): void {
  const blockId = subtask.nodeId || subtask.blockId;
  if (blockId) void openBlockById(blockId);
}

async function toggleGoalSubtaskStatus(task: Task, subtask: SubTask): Promise<void> {
  if (task.isVirtual) return;
  const blockId = subtask.nodeId || subtask.blockId;
  if (!blockId || pendingGoalTaskIds.value.has(subtask.id)) return;
  const nextStatus = subtask.status === 'completed' || subtask.status === 'cancelled' || subtask.completed ? 'pending' : 'completed';
  pendingGoalTaskIds.value = new Set(pendingGoalTaskIds.value).add(subtask.id);
  try {
    const completedAt = await updateTaskMarkdown(blockId, nextStatus === 'completed', true, undefined, nextStatus);
    subtask.status = nextStatus;
    subtask.completed = nextStatus === 'completed';
    if (completedAt) subtask.completedAt = completedAt;
    else delete subtask.completedAt;
    await loadGoalsData({ taskUseCache: false });
  } catch (error) {
    console.error('[GoalPanel] Failed to update subtask status', error);
  } finally {
    const nextPending = new Set(pendingGoalTaskIds.value);
    nextPending.delete(subtask.id);
    pendingGoalTaskIds.value = nextPending;
  }
}

function startGoalTaskFocus(task: Task): void {
  eventBus.emit(Events.FOCUS_TIMER_PANEL_OPEN_REQUEST, {
    target: createTaskFocusTarget(task),
    showPanel: true
  });
}

async function toggleGoalTaskStatus(task: Task): Promise<void> {
  if (task.isVirtual || task.type !== 'block' || !task.blockId || pendingGoalTaskIds.value.has(task.id)) {
    return;
  }
  const nextStatus = task.status === 'completed' || task.status === 'cancelled' ? 'pending' : 'completed';
  pendingGoalTaskIds.value = new Set(pendingGoalTaskIds.value).add(task.id);
  try {
    await updateTaskMarkdown(task.blockId, nextStatus === 'completed', true, undefined, nextStatus);
    task.status = nextStatus;
    if (nextStatus === 'completed') task.completedAt = new Date().toISOString();
    else delete task.completedAt;
    await loadGoalsData({ taskUseCache: false });
  } catch {
    // The task manager will surface the authoritative state on its next refresh.
  } finally {
    const nextPending = new Set(pendingGoalTaskIds.value);
    nextPending.delete(task.id);
    pendingGoalTaskIds.value = nextPending;
  }
}

interface ProgressOperation { goalId: string; run: () => Promise<unknown>; afterSuccess?: () => void; saved?: boolean; manualEntry?: GoalProgressEntry }
interface ManualProgressOperation extends ProgressOperation { manualEntry: GoalProgressEntry }

function withPendingManualProgress(goal: GoalListItem): GoalListItem {
  const subgoals = goal.subgoals?.map(withPendingManualProgress);
  if (goal.progressMode !== 'manual' || goal.derivedFromSubgoals) {
    return subgoals ? { ...goal, subgoals } : goal;
  }
  // A storage event may publish a saved entry before the queue advances.
  // Only preview entries missing from the authoritative snapshot.
  const savedIds = new Set((goal.progressEntries || []).map(entry => entry.id));
  const pendingEntries = manualProgressQueue.value
    .filter(operation => operation.goalId === goal.id && !savedIds.has(operation.manualEntry.id))
    .map(operation => operation.manualEntry);
  if (!pendingEntries.length) return goal;
  const progressCurrent = (goal.progressCurrent || 0) + pendingEntries.reduce((sum, entry) => sum + entry.value, 0);
  const today = goalDateKey();
  return {
    ...goal,
    progressCurrent,
    todayProgress: (goal.todayProgress || 0) + pendingEntries.filter(entry => entry.date === today).reduce((sum, entry) => sum + entry.value, 0),
    progressPercent: (goal.progressTarget || 0) > 0 ? Math.max(0, Math.min(100, Math.round(progressCurrent / goal.progressTarget! * 100))) : 0,
    subgoals
  };
}

async function drainManualProgress(retrying = false): Promise<void> {
  if (busy.value || drainingManualProgress.value || (failedOperation.value && !retrying)) return;
  drainingManualProgress.value = true;
  try {
    while (manualProgressQueue.value.length) {
      await runOperation(manualProgressQueue.value[0]);
      if (failedOperation.value) break;
      manualProgressQueue.value.shift();
    }
  } finally {
    drainingManualProgress.value = false;
  }
}

async function runOperation(operation: ProgressOperation) {
  if (busy.value) return;
  busy.value = true;
  progressError.value = '';
  try {
    if (!operation.saved) { await operation.run(); operation.saved = true; }
    await refreshGoalProgress();
    const goal = goalItems.value.find(item => item.id === operation.goalId);
    if (goal) statusFilter.value = goalStatus(goal);
    failedOperation.value = null;
    operation.afterSuccess?.();
  } catch (error) {
    failedOperation.value = operation;
    progressError.value = `${t('goalPanel.progressSaveFailed')}: ${error instanceof Error ? error.message : String(error)}`;
  } finally { busy.value = false; }
}
async function retry() {
  if (failedOperation.value?.manualEntry) await drainManualProgress(true);
  else if (failedOperation.value) await runOperation(failedOperation.value);
  else { progressError.value = ''; await loadGoalsData(); }
}
function discardRetry() { manualProgressQueue.value = []; failedOperation.value = null; progressError.value = ''; }
function isQuantityGoal(goal: GoalListItem) { return goal.derivedFromSubgoals === true || (goal.progressMode || 'tasks') !== 'tasks'; }
function isGoalPaused(goal: GoalListItem): boolean {
  if (goal.paused) return true;
  return !!goal.parentGoalId && !!goalItems.value.find(parent => parent.id === goal.parentGoalId)?.paused;
}
function goalUnit(goal: GoalListItem) {
  return goalDisplayUnit(goal, t);
}
function goalValueLabel(goal: GoalListItem) {
  if (goal.derivedFromSubgoals && goal.progressUnit === '%') return `${formatGoalValue(goal.progressCurrent)}%`;
  return isQuantityGoal(goal) ? `${formatGoalValue(goal.progressCurrent)}/${formatGoalValue(goal.progressTarget)} ${goalUnit(goal)}`.trim() : `${goal.completedTasks}/${goal.totalTasks}`;
}
function goalProgressBarHint(goal: GoalListItem) {
  if (goal.progressMode === 'manual' && goal.status !== 'completed' && !goal.derivedFromSubgoals) return t('goalPanel.manualProgressHint');
  if (goal.derivedFromSubgoals) return t('goalPanel.subgoalProgressHint');
  return undefined;
}
function describeGoalProgress(goal: GoalListItem) {
  if (goal.status === 'completed') return t('goalPanel.progressComplete');
  if (goal.progressMode === 'habit') return goal.habitMissing ? t('goalPanel.habitMissing') : `${t('goalPanel.habitProgressHint')} · ${goal.habitStartDate || t('goalManager.allHistory')} ~ ${goal.habitEndDate || t('goalManager.noEndDate')}`;
  if (goal.progressMode === 'manual') return t('goalPanel.manualProgressHint');
  if (goal.progressMode === 'focus') return t('goalPanel.focusProgressHint');
  if (!goal.scopeCount) return t('goalPanel.selectScopeFirst');
  if (!goal.totalTasks) return t('goalPanel.noStatTasks');
  return `${t('goalPanel.remainingPrefix')} ${goal.remainingTasks} ${t('goalPanel.remainingSuffix')}`;
}
function newEntry(value: number, date = goalDateKey(), note = ''): GoalProgressEntry {
  return { id: `progress-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`, value, date, note: note || undefined, createdAt: new Date().toISOString() };
}
function adjustManualProgress(goal: GoalListItem, amount: 1 | -1) {
  const latest = findGoal(displayedGoalItems.value, goal.id);
  if (!latest || manualAdjustmentBlocked.value || isGoalPaused(latest) || latest.progressMode !== 'manual' || latest.derivedFromSubgoals) return;
  if ((latest.progressCurrent || 0) + amount < 0) return;
  const entry = newEntry(amount);
  manualProgressQueue.value.push({ goalId: goal.id, manualEntry: entry, run: () => mutateGoalProgress(goal.id, { type: 'record', entry }) });
  void drainManualProgress();
}
async function toggleGoalPaused(goal: GoalListItem) {
  if (!mutationBlocked.value) await runOperation({ goalId: goal.id, run: () => mutateGoalProgress(goal.id, { type: 'pause', paused: !goal.paused }) });
}
function startGoalFocus(goal: GoalListItem) {
  if (isGoalPaused(goal) || mutationBlocked.value) return;
  eventBus.emit(Events.FOCUS_TIMER_PANEL_OPEN_REQUEST, { target: { type: 'goal', id: goal.id, name: goal.name, emoji: goal.emoji || '🎯' }, showPanel: true });
}
function openRecords(goal: GoalListItem) { if (goal.progressMode === 'habit') { openHabit(goal); return; } selectedGoalId.value = goal.id; if (!failedOperation.value) progressError.value = ''; }
function openHabit(goal: GoalListItem) {
  if (!goal.habitId || goal.habitMissing) { emit('open-task-scope', 'goals'); return; }
  eventBus.emit(Events.HABIT_TRACKER_PANEL_OPEN_REQUEST, { target: 'habit-detail', habitId: goal.habitId });
}
async function saveRecord(submission: GoalProgressSubmission) {
  const goal = selectedGoal.value;
  if (!goal || mutationBlocked.value) return;
  if (!isGoalProgressDate(submission.date) || submission.date > goalDateKey()) { progressError.value = t('goalPanel.invalidDate'); return; }
  if (goal.progressMode === 'manual') {
    const previous = goal.progressEntries?.find(entry => entry.id === submission.entryId);
    const entry = { ...(previous || newEntry(submission.value)), value: submission.value, date: submission.date, note: submission.note || undefined };
    await runOperation({ goalId: goal.id, run: () => mutateGoalProgress(goal.id, { type: submission.entryId ? 'edit' : 'record', entry }), afterSuccess: () => recordDialogRef.value?.resetForm() });
  } else {
    const rawMinutes = submission.value * goalFocusUnitMinutes(goal);
    const minutes = Math.round(rawMinutes);
    if (!Number.isFinite(minutes) || rawMinutes < 1 - 1e-9) { progressError.value = t('goalPanel.invalidFocusProgress'); return; }
    const id = submission.entryId || `goal-focus-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const timestamp = new Date(`${submission.date}T12:00:00`).getTime();
    await runOperation({ goalId: goal.id, run: async () => {
      await getFocusTimerData({ strict: true });
      if (submission.entryId) await editFocusSessionRecord(id, { minutes, date: submission.date, note: submission.note });
      else await addFocusSession(minutes, { type: 'goal', id: goal.id, name: goal.name, emoji: goal.emoji }, { sessionId: id, date: submission.date, timestamp, note: submission.note });
      window.dispatchEvent(new CustomEvent('pinch-focus-session'));
    }, afterSuccess: () => recordDialogRef.value?.resetForm() });
  }
}
async function removeRecord(goal: GoalListItem, id: string) {
  await runOperation({ goalId: goal.id, run: async () => {
    if (goal.progressMode === 'manual') await mutateGoalProgress(goal.id, { type: 'remove', entryId: id });
    else {
      await getFocusTimerData({ strict: true });
      await deleteFocusSessionRecord(id);
      window.dispatchEvent(new CustomEvent('pinch-focus-session'));
    }
  }, afterSuccess: () => recordDialogRef.value?.resetForm() });
}
async function removeSelectedRecord(id: string) { if (selectedGoal.value && !mutationBlocked.value) await removeRecord(selectedGoal.value, id); }
function isGoalOverdue(goal: GoalListItem) { return !goal.paused && goal.status !== 'completed' && !!goal.dueDate && goal.dueDate < goalDateKey(); }
async function openGoal(goal: GoalListItem) {
  if (goal.derivedFromSubgoals) {
    emit('open-task-scope', 'goals');
    return;
  }
  if (isQuantityGoal(goal)) openRecords(goal);
  else await openTaskViewByRequest({ view: 'gantt', source: buildGoalDocumentSource(goal.id), documentId: 'all' });
}
let lastHighlight = '';
watch([() => props.show, () => props.highlightGoalId, goalItems], () => {
  if (!props.show) { lastHighlight = ''; return; }
  if (!props.highlightGoalId || props.highlightGoalId === lastHighlight) return;
  const goal = goalItems.value.find(item => item.id === props.highlightGoalId);
  if (!goal) return;
  statusFilter.value = goalStatus(goal);
  lastHighlight = goal.id;
  void nextTick(() => {
    const cards = goalPagePanelRef.value?.querySelectorAll<HTMLElement>('[data-goal-id]');
    Array.from(cards || []).find(card => card.dataset.goalId === props.highlightGoalId)?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  });
}, { immediate: true });
</script>
<style scoped>
.goal-page-panel {
  --goal-card-background: color-mix(in srgb, var(--b3-theme-background) 96%, var(--b3-theme-on-background));
  position: absolute;
  inset: 0;
  z-index: 2;
  box-sizing: border-box;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  padding: 10px;
  background-color: var(--b3-theme-background);
  -ms-overflow-style: none;
  scrollbar-width: none;
}

.goal-page-panel::-webkit-scrollbar {
  display: none;
}

.goal-page-header {
  display: flex;
  flex-direction: column;
  padding-bottom: 10px;
}

.goal-page-header-content {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
}

.goal-page-header-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 8px;
}

.goal-page-title {
  font-size: 18px;
  font-weight: 700;
  color: var(--b3-theme-on-background);
}

.goal-manage-btn {
  padding: 8px 12px;
  border: none;
  border-radius: 12px;
  background: var(--b3-list-hover);
  color: var(--b3-theme-on-background);
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
}

.goal-feedback {
  margin-bottom: 10px;
  padding: 10px 12px;
  border-radius: 12px;
  font-size: 12px;
}

.goal-feedback.is-error {
  background: var(--goal-card-background);
  color: var(--b3-theme-on-background);
}

.goal-empty {
  font-size: 12px;
  color: var(--b3-theme-on-surface);
}

.goal-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.goal-status-tabs {
  display: flex;
  gap: 6px;
  margin-bottom: 2px;
  padding: 3px;
  border-radius: 10px;
  background: var(--b3-list-hover);
}

.goal-status-tabs button {
  flex: 1;
  padding: 7px 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--b3-theme-on-surface);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.goal-status-tabs button:hover {
  color: var(--b3-theme-on-background);
  background: var(--b3-theme-background);
}

.goal-status-tabs button.active {
  color: var(--b3-theme-on-background);
  background: var(--b3-theme-background);
  font-weight: 700;
  box-shadow: 0 2px 8px rgb(0 0 0 / 0.05);
}

.goal-status-tabs button span {
  margin-left: 3px;
  opacity: .75;
}

.goal-card,
.goal-subgoal-card {
  background: var(--goal-card-background);
  border: 1px solid var(--b3-border-color);
}

.goal-card {
  padding: 10px;
  border-radius: 16px;
}

.goal-title-button { background: transparent; border: 0; padding: 0; font: inherit; font-weight: 700; text-align: left; cursor: pointer; }
.goal-progress-row { display: flex; align-items: center; gap: 10px; }
.goal-progress-row .goal-progress-bar { flex: 1; min-width: 0; }
.goal-card-actions { gap: 6px; flex: 0 0 auto; white-space: nowrap; }
.goal-card-actions button:disabled { opacity: .5; cursor: default; }
.goal-feedback button { margin-left: 8px; padding: 3px 8px; border: 0; border-radius: 6px; cursor: pointer; color: inherit; }
.goal-subgoal-list { display: flex; flex-direction: column; gap: 8px; padding: 10px 0 0; }
.goal-subgoal-card { padding: 10px; border-radius: 12px; background: var(--b3-list-hover); }
.goal-subgoal-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 7px; }
.goal-subgoal-name { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; overflow: hidden; padding: 0; border: 0; background: transparent; color: var(--b3-theme-on-background); font: inherit; font-size: 12px; font-weight: 700; cursor: pointer; text-align: left; }
.goal-subgoal-name > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.goal-subgoal-card .goal-card-count { font-size: 12px; }
.goal-subgoal-actions { display: flex; align-items: center; justify-content: flex-end; flex: 0 0 auto; gap: 6px; margin-left: auto; white-space: nowrap; }
.goal-subgoal-actions > button { min-height: 24px; padding: 4px 8px; border: 0; border-radius: 8px; background: var(--b3-theme-background); color: var(--b3-theme-on-background); font: inherit; font-size: 11px; cursor: pointer; }

.goal-card.is-highlighted {
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--b3-theme-on-background) 16%, transparent);
  border-color: var(--b3-theme-on-surface);
}

.goal-card:focus-visible {
  outline: 2px solid var(--b3-theme-on-surface);
  outline-offset: 2px;
}

.goal-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.goal-tasks-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 24px;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--b3-theme-on-surface);
  cursor: pointer;
}

.goal-tasks-toggle:hover {
  background: var(--b3-list-hover);
  color: var(--b3-theme-on-background);
}

.goal-tasks-toggle :deep(svg) {
  fill: currentColor;
  transition: transform .16s ease;
}

.goal-tasks-toggle.expanded :deep(svg) {
  transform: rotate(90deg);
}

.goal-card-main {
  min-width: 0;
  flex: 1;
}

.goal-card-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.goal-card-flag {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 18px;
  height: 18px;
  font-size: 16px;
  line-height: 1;
}

.goal-card-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 700;
  color: var(--b3-theme-on-background);
}

.goal-card-count {
  flex-shrink: 0;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 700;
  color: var(--b3-theme-on-background);
}

.goal-state-chip {
  display: inline-flex;
  align-items: center;
  padding: 4px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
}

.goal-state-chip.success,
.goal-state-chip.muted,
.goal-state-chip.danger {
  background: var(--b3-theme-background);
  color: var(--b3-theme-on-surface);
}

.goal-card-meta {
  margin-top: 6px;
  font-size: 12px;
  color: var(--b3-theme-on-surface);
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.goal-due-date-info,
.goal-today-progress {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--b3-theme-background);
  color: var(--b3-theme-on-surface);
  white-space: nowrap;
}

.goal-due-date-info.is-overdue {
  background: #f98f7a;
  color: var(--b3-theme-background);
}

.goal-progress {
  margin-top: 12px;
}

.goal-task-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--b3-border-color);
}

.goal-task-list :deep(.task-card) {
  cursor: default;
  background: var(--b3-theme-background);
  box-shadow: var(--pinch-shadow);
}

.goal-task-list :deep(.task-card:hover) {
  box-shadow: 0 4px 12px rgb(0 0 0 / .1);
}

.goal-progress-bar {
  position: relative;
  height: 8px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--b3-list-hover);
}

.goal-progress-bar span {
  position: absolute;
  inset: 0 auto 0 0;
  display: block;
  border-radius: inherit;
  background: #ee6f5b;
}

.goal-progress-text {
  margin-top: 8px;
  font-size: 12px;
  color: var(--b3-theme-on-surface);
}

.goal-today-progress {
  font-size: 12px;
  font-weight: 600;
}

.goal-progress-actions {
  display: flex;
  align-items: center;
  flex: 0 0 auto;
  gap: 6px;
}

.goal-progress-adjust,
.goal-card-actions button {
  border: 0;
  border-radius: 8px;
  background: var(--b3-theme-background);
  color: var(--b3-theme-on-background);
  font: inherit;
  font-size: 16px;
  font-weight: 700;
  cursor: pointer;
}

.goal-progress-adjust.is-primary {
  background: var(--b3-theme-on-background);
  color: var(--b3-theme-background);
}

.goal-progress-adjust:disabled {
  opacity: .5;
  cursor: default;
}

.goal-card-actions {
  display: flex;
  justify-content: flex-end;
  margin-left: auto;
}

.goal-card-actions button {
  min-height: 24px;
  font-size: 11px;
  font-weight: 600;
}

.goal-progress-history {
  margin-top: 8px;
  color: var(--b3-theme-on-surface);
  font-size: 11px;
}

.goal-progress-history summary {
  cursor: pointer;
  user-select: none;
}

.goal-progress-history-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--b3-border-color);
}

.goal-progress-history-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.goal-progress-history-item button {
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--b3-theme-on-surface);
  font: inherit;
  cursor: pointer;
}

.goal-progress-history-item button:hover {
  background: var(--b3-theme-background);
}

.icon-button {
  background: none;
  border: none;
  cursor: pointer;
  padding: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.icon-button .icon {
  color: var(--b3-theme-on-background);
}

@media (max-width: 720px) {
  .goal-page-panel .goal-card-count {
    align-self: flex-start;
  }
}

</style>
