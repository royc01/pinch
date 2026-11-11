import { computed, onMounted, onUnmounted, ref } from 'vue';
import { getFocusTimerData, getHabits, TaskRepository, type FocusSessionRecord, type Habit, type Task } from '@/api';
import { loadGoals, saveGoals, updateGoalTaskMembership, upsertGoal, type Goal } from '@/goalRepository';
import type { GoalTaskSource } from '@/utils/goalTaskMembership';
import { buildGoalProgressSummaries, type GoalProgressStatus } from '@/utils/goalProgress';
import { loadGoalScopeDocuments, type GoalScopeDocument } from '@/utils/goalScopeDocuments';
import { eventBus, Events } from '@/utils/eventBus';
import { translate } from '@/composables/useI18n';

export interface GoalListItem extends Goal {
  missingGroup?: boolean;
  documentGroupName?: string;
  documentCount: number;
  taskMemberCount: number;
  scopeCount: number;
  documentSummary: string;
  totalTasks: number;
  completedTasks: number;
  remainingTasks: number;
  progressPercent: number;
  progressCurrent?: number;
  progressTarget?: number;
  progressUnit?: string;
  todayProgress?: number;
  focusMinutes?: number;
  derivedFromSubgoals?: boolean;
  habitMissing?: boolean;
  subgoals?: GoalListItem[];
  status: GoalProgressStatus;
}

// Goals are shown by several independently mounted surfaces (the main view,
// sidebar and goal panel). Keep one snapshot and one event subscription set so
// a task change does not make every surface reload all block tasks.
const goalDefinitions = ref<Goal[]>([]);
const goalDocuments = ref<GoalScopeDocument[]>([]);
const goalTasks = ref<Task[]>([]);
const goalItems = ref<GoalListItem[]>([]);
const focusSessionRecords = ref<FocusSessionRecord[]>([]);
const goalHabits = ref<Habit[]>([]);
const goalsLoading = ref(false);
const goalLoadError = ref('');
const habitLoadError = ref('');
const goalsError = computed(() => goalLoadError.value || habitLoadError.value);
let refreshTimer: number | null = null;
let settleRefreshTimer: number | null = null;
let refreshTaskUseCache = true;
let latestLoadId = 0;
let latestFocusReadId = 0;
let latestHabitReadId = 0;
let mountedConsumers = 0;
const unsubscribers: Array<() => void> = [];

export const useGoals = () => {
  const buildGoalScopeSummary = (documentCount: number, taskMemberCount: number): string => {
    const parts: string[] = [];
    if (documentCount > 0) {
      parts.push(`${documentCount} ${translate('goalPanel.documentCountSuffix')}`);
    }
    if (taskMemberCount > 0) {
      parts.push(`${taskMemberCount} ${translate('goalPanel.taskCountSuffix', 'tasks')}`);
    }
    return parts.length > 0
      ? parts.join(', ')
      : translate('goalPanel.noScopeSelected', translate('goalPanel.noDocumentSelected'));
  };

  const refreshGoalHabits = async (goals: Goal[], loadId: number) => {
    const readId = ++latestHabitReadId;
    if (!goals.some(goal => goal.progressMode === 'habit')) {
      habitLoadError.value = '';
      return;
    }
    try {
      const habits = await getHabits({ strict: true });
      if (loadId !== latestLoadId || readId !== latestHabitReadId) return;
      goalHabits.value = habits;
      habitLoadError.value = '';
      publishGoalItems();
    } catch (error) {
      if (loadId !== latestLoadId || readId !== latestHabitReadId) return;
      // Retain the last good snapshot and let other goal sources keep loading.
      habitLoadError.value = error instanceof Error ? error.message : translate('goalPanel.loadFailed');
    }
  };

  const loadGoalsData = async (options: { taskUseCache?: boolean } = {}) => {
    // Goal progress must reflect the current document contents. The persisted
    // task cache can be up to ten minutes old and otherwise leaves every goal
    // showing as empty until it expires.
    const { taskUseCache = false } = options;
    const loadId = ++latestLoadId;
    goalsLoading.value = true;
    goalLoadError.value = '';

    try {
      const goalsPromise = loadGoals();
      // Keep completed archive records for the goal workbench's weekly review.
      // Progress and next-action selectors independently exclude archived tasks.
      const tasksPromise = TaskRepository.getBlockTasks(taskUseCache, { includeArchived: true }, { useLiveDom: false });
      // Keep a rejection observed while goal definitions are resolved first.
      // We still await it below so task-scan failures follow the normal error path.
      void tasksPromise.catch(() => undefined);
      const nextGoals = await goalsPromise;

      if (loadId !== latestLoadId) {
        return;
      }

      // Tags are available with each task, whereas goal labels come from this
      // separate repository. Publish definitions immediately so goal badges do
      // not wait for the more expensive full task scan used for progress.
      goalDefinitions.value = nextGoals;
      publishGoalItems(nextGoals);
      const habitsPromise = refreshGoalHabits(nextGoals, loadId);
      const tasks = await tasksPromise;

      if (loadId !== latestLoadId) {
        return;
      }

      goalTasks.value = tasks;
      const focusReadId = ++latestFocusReadId;
      const focusData = nextGoals.some(goal => goal.progressMode === 'focus')
        ? await getFocusTimerData({ strict: true })
        : { sessionRecords: focusSessionRecords.value };
      if (loadId !== latestLoadId) return;
      if (focusReadId === latestFocusReadId) focusSessionRecords.value = focusData.sessionRecords;
      publishGoalItems(nextGoals, tasks);

      // The document picker needs a separate notebook/SQL scan, but the goal
      // overview only needs definitions and tasks.
      void loadGoalScopeDocuments(tasks).then((nextGoalDocuments) => {
        if (loadId === latestLoadId) goalDocuments.value = nextGoalDocuments;
      }).catch(error => console.error('[Goals] Document scope refresh failed', error));
      await habitsPromise;
    } catch (error) {
      if (loadId !== latestLoadId) return;
      goalLoadError.value = error instanceof Error ? error.message : translate('goalPanel.loadFailed');
    } finally {
      if (loadId === latestLoadId) goalsLoading.value = false;
    }
  };

  const publishGoalItems = (goals = goalDefinitions.value, tasks = goalTasks.value) => {
    const toGoalItem = (summary: ReturnType<typeof buildGoalProgressSummaries>[number]): GoalListItem => ({
        ...summary.goal,
        documentCount: summary.documentCount,
        taskMemberCount: summary.taskMemberCount,
        scopeCount: summary.documentCount + summary.taskMemberCount,
        documentSummary: buildGoalScopeSummary(summary.documentCount, summary.taskMemberCount),
        totalTasks: summary.totalTasks,
        completedTasks: summary.completedTasks,
        remainingTasks: Math.max(0, summary.totalTasks - summary.completedTasks),
        progressPercent: summary.progressPercent,
        progressCurrent: summary.progressCurrent,
        progressTarget: summary.progressTarget,
        progressUnit: summary.progressUnit,
        todayProgress: summary.todayProgress,
        focusMinutes: summary.focusMinutes,
        derivedFromSubgoals: summary.derivedFromSubgoals,
        habitMissing: summary.habitMissing,
        subgoals: summary.subgoals.map(toGoalItem),
        status: summary.status
      });
    goalItems.value = buildGoalProgressSummaries(goals, tasks, focusSessionRecords.value, goalHabits.value)
      .filter(summary => !summary.goal.parentGoalId)
      .map(toGoalItem);
  };

  const refreshGoalProgress = async () => {
    // Invalidate older scans which may have read before a progress mutation.
    const loadId = ++latestLoadId;
    const nextGoals = await loadGoals({ strict: true });
    if (loadId !== latestLoadId) return;
    goalDefinitions.value = nextGoals;
    goalLoadError.value = '';
    publishGoalItems();
    const focusReadId = ++latestFocusReadId;
    const [data] = await Promise.all([
      nextGoals.some(goal => goal.progressMode === 'focus') ? getFocusTimerData({ strict: true }) : null,
      refreshGoalHabits(nextGoals, loadId)
    ]);
    if (loadId !== latestLoadId) return;
    if (data && focusReadId === latestFocusReadId) focusSessionRecords.value = data.sessionRecords;
    goalsLoading.value = false;
    publishGoalItems();
  };

  const refreshGoalDocuments = async (options: { taskUseCache?: boolean } = {}) => {
    const { taskUseCache = false } = options;
    let tasks: Task[] = [];
    try {
      tasks = await TaskRepository.getBlockTasks(taskUseCache, { includeArchived: true }, { useLiveDom: false });
    } catch (error) {
      console.error('[Goals] refreshGoalDocuments: task refresh failed', error);
    }
    goalTasks.value = tasks;
    goalDocuments.value = await loadGoalScopeDocuments(tasks);
  };

  const scheduleRefresh = (taskUseCache: boolean, delay = 120) => {
    if (typeof window === 'undefined') {
      void loadGoalsData({ taskUseCache });
      return;
    }

    refreshTaskUseCache = refreshTaskUseCache && taskUseCache;
    if (refreshTimer !== null) {
      clearTimeout(refreshTimer);
    }

    refreshTimer = window.setTimeout(() => {
      const nextTaskUseCache = refreshTaskUseCache;
      refreshTimer = null;
      refreshTaskUseCache = true;
      void loadGoalsData({ taskUseCache: nextTaskUseCache });
    }, delay);
  };

  const scheduleSettledRefresh = (delay = 520) => {
    if (typeof window === 'undefined') {
      void loadGoalsData({ taskUseCache: false });
      return;
    }

    if (settleRefreshTimer !== null) {
      clearTimeout(settleRefreshTimer);
    }

    settleRefreshTimer = window.setTimeout(() => {
      settleRefreshTimer = null;
      void loadGoalsData({ taskUseCache: false });
    }, delay);
  };

  const saveGoalDefinitions = async (goals: Goal[]) => {
    await saveGoals(goals, { preserveProgress: true });
    await loadGoalsData({ taskUseCache: false });
  };

  const saveTaskGoalMembership = async (task: GoalTaskSource, goalIds: readonly string[]) => {
    goalDefinitions.value = await updateGoalTaskMembership(task, goalIds);
    await loadGoalsData({ taskUseCache: false });
  };

  const saveGoalDefinition = async (goal: Goal) => {
    goalDefinitions.value = await upsertGoal(goal);
    await loadGoalsData({ taskUseCache: false });
  };

  onMounted(() => {
    mountedConsumers += 1;
    if (mountedConsumers !== 1) {
      return;
    }
    unsubscribers.push(
      eventBus.on(Events.HABITS_UPDATED, (payload?: { habits?: Habit[] }) => {
        if (Array.isArray(payload?.habits)) {
          latestHabitReadId++;
          goalHabits.value = payload.habits;
          habitLoadError.value = '';
          publishGoalItems();
          return;
        }
        void refreshGoalHabits(goalDefinitions.value, latestLoadId);
      }),
      eventBus.on(Events.GOALS_UPDATED, (payload) => {
        if (Array.isArray(payload?.goals)) {
          goalDefinitions.value = payload.goals;
          publishGoalItems();
        }
        scheduleRefresh(true);
      }),
      eventBus.on(Events.TASK_CHANGED, () => {
        scheduleRefresh(false);
        scheduleSettledRefresh();
      }),
      // Calendar editors publish an optimistic date update before the host
      // transaction has finished. Refresh goals from that same update so a
      // due-date-only edit follows the already-working start-date path.
      eventBus.on(Events.TASK_DATE_CHANGED, () => {
        scheduleRefresh(false);
        scheduleSettledRefresh();
      }),
      eventBus.on(Events.TASK_ADDED, () => {
        scheduleRefresh(false);
        scheduleSettledRefresh();
      }),
      eventBus.on(Events.TASK_DELETED, () => {
        scheduleRefresh(false);
        scheduleSettledRefresh(260);
      }),
      eventBus.on(Events.TASK_UPDATED, () => {
        scheduleRefresh(false);
      })
    );

    const handleFocusSession = () => {
      const readId = ++latestFocusReadId;
      void getFocusTimerData({ strict: true }).then(data => {
        if (readId !== latestFocusReadId) return;
        focusSessionRecords.value = data.sessionRecords;
        publishGoalItems();
      }).catch(error => {
        if (readId === latestFocusReadId) goalLoadError.value = error instanceof Error ? error.message : translate('goalPanel.loadFailed');
      });
    };
    window.addEventListener('pinch-focus-session', handleFocusSession);
    unsubscribers.push(() => window.removeEventListener('pinch-focus-session', handleFocusSession));

    const refreshVisible = () => {
      if (document.visibilityState === 'visible') void refreshGoalProgress().catch(error => {
        goalLoadError.value = error instanceof Error ? error.message : translate('goalPanel.loadFailed');
      });
    };
    document.addEventListener('visibilitychange', refreshVisible);
    unsubscribers.push(() => document.removeEventListener('visibilitychange', refreshVisible));
    let midnightTimer: number;
    const scheduleMidnight = () => {
      const now = new Date();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      midnightTimer = window.setTimeout(() => { publishGoalItems(); scheduleMidnight(); }, midnight.getTime() - now.getTime() + 50);
    };
    scheduleMidnight();
    unsubscribers.push(() => window.clearTimeout(midnightTimer));

    // Render from the same recent task snapshot used by the calendar first.
    // A fresh scan follows immediately so goal progress is still reconciled
    // with the current document contents in the background.
    void loadGoalsData({ taskUseCache: true });
    scheduleSettledRefresh(0);
  });

  onUnmounted(() => {
    mountedConsumers = Math.max(0, mountedConsumers - 1);
    if (mountedConsumers !== 0) {
      return;
    }
    latestLoadId++;
    latestFocusReadId++;
    latestHabitReadId++;
    unsubscribers.splice(0).forEach(unsubscribe => unsubscribe());
    if (refreshTimer !== null && typeof window !== 'undefined') {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    if (settleRefreshTimer !== null && typeof window !== 'undefined') {
      clearTimeout(settleRefreshTimer);
      settleRefreshTimer = null;
    }
  });

  return {
    goalDefinitions,
    goalDocuments,
    goalTasks,
    goalItems,
    focusSessionRecords,
    goalHabits,
    goalsLoading,
    goalsError,
    loadGoalsData,
    refreshGoalProgress,
    refreshGoalDocuments,
    saveGoalDefinitions,
    saveGoalDefinition,
    saveTaskGoalMembership
  };
};
