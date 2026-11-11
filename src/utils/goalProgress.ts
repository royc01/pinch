import type { FocusSessionRecord, Habit, Task } from '@/api';
import type { Goal } from '@/goalRepository';
import { isTaskInGoalScope } from '@/utils/goalTaskMembership';
import { goalDateKey, goalFocusSessions, goalFocusUnitMinutes } from '@/utils/goalProgressValues';
import { getGoalHabitProgress } from '@/utils/goalHabitProgress';

export type GoalProgressStatus = 'empty' | 'in-progress' | 'completed';

export interface GoalProgressSummary {
  goal: Goal;
  totalTasks: number;
  completedTasks: number;
  progressPercent: number;
  status: GoalProgressStatus;
  documentCount: number;
  taskMemberCount: number;
  progressCurrent: number;
  progressTarget: number;
  progressUnit?: string;
  todayProgress: number;
  focusMinutes: number;
  subgoals: GoalProgressSummary[];
  derivedFromSubgoals: boolean;
  habitMissing?: boolean;
}

function buildDocumentKey(notebookId: string, documentId: string): string {
  return `${notebookId}:${documentId}`;
}

function isTaskCountable(task: Task): boolean {
  const notebookId = typeof task.notebookId === 'string' ? task.notebookId.trim() : '';
  const rootId = typeof task.rootId === 'string' ? task.rootId.trim() : '';
  if (!notebookId || !rootId) {
    return false;
  }
  if (task.archived) {
    return false;
  }
  if (task.status === 'cancelled') {
    return false;
  }
  if (task.isVirtual) {
    return false;
  }
  return true;
}

function buildCountableTasksById(tasks: Task[]): Map<string, Task> {
  const countableTasks = new Map<string, Task>();
  tasks.forEach((task) => {
    if (!isTaskCountable(task)) {
      return;
    }
    countableTasks.set(task.id, task);
  });
  return countableTasks;
}

function buildGoalDocumentKeys(goal: Goal): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();

  goal.members.forEach((member) => {
    const notebookId = typeof member.notebookId === 'string' ? member.notebookId.trim() : '';
    const documentId = typeof member.documentId === 'string' ? member.documentId.trim() : '';
    if (!notebookId || !documentId) {
      return;
    }

    const key = buildDocumentKey(notebookId, documentId);
    if (seen.has(key)) {
      return;
    }

    seen.add(key);
    keys.push(key);
  });

  return keys;
}

function buildGoalTaskMemberIds(goal: Goal): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();

  (goal.taskMembers || []).forEach((member) => {
    const taskId = typeof member.taskId === 'string' ? member.taskId.trim() : '';
    if (!taskId || seen.has(taskId)) {
      return;
    }
    seen.add(taskId);
    ids.push(taskId);
  });

  return ids;
}

function addGoalIndexEntry(index: Map<string, Set<number>>, key: string, goalIndex: number): void {
  if (!key) return;
  const goalIndexes = index.get(key) || new Set<number>();
  goalIndexes.add(goalIndex);
  index.set(key, goalIndexes);
}

function addCandidateGoalIndexes(
  target: Set<number>,
  source: ReadonlySet<number> | undefined
): void {
  source?.forEach(goalIndex => target.add(goalIndex));
}

export function buildGoalProgressSummaries(
  goals: Goal[],
  tasks: Task[],
  focusSessions: FocusSessionRecord[] = [],
  habits: Habit[] = []
): GoalProgressSummary[] {
  const countableTasksById = buildCountableTasksById(tasks);

  // Index the scopes once. The previous implementation scanned every task for
  // every goal, which becomes expensive in workspaces with many goals. Path
  // scopes still use the canonical matcher below; the index only narrows the
  // set of goals that could possibly contain a task.
  const directTaskGoalIndexes = new Map<string, Set<number>>();
  const documentGoalIndexes = new Map<string, Set<number>>();
  const pathScopeGoalIndexesByNotebook = new Map<string, Set<number>>();
  const totals = goals.map(() => ({ totalTasks: 0, completedTasks: 0 }));

  goals.forEach((goal, goalIndex) => {
    goal.members.forEach((member) => {
      const notebookId = typeof member.notebookId === 'string' ? member.notebookId.trim() : '';
      const documentId = typeof member.documentId === 'string' ? member.documentId.trim() : '';
      if (!notebookId || !documentId) return;
      addGoalIndexEntry(documentGoalIndexes, buildDocumentKey(notebookId, documentId), goalIndex);
      if (typeof member.path === 'string' && member.path.trim()) {
        addGoalIndexEntry(pathScopeGoalIndexesByNotebook, notebookId, goalIndex);
      }
    });
    (goal.taskMembers || []).forEach((member) => {
      addGoalIndexEntry(directTaskGoalIndexes, typeof member.taskId === 'string' ? member.taskId.trim() : '', goalIndex);
      addGoalIndexEntry(directTaskGoalIndexes, typeof member.blockId === 'string' ? member.blockId.trim() : '', goalIndex);
      addGoalIndexEntry(directTaskGoalIndexes, typeof member.repeatSeriesId === 'string' ? member.repeatSeriesId.trim() : '', goalIndex);
    });
  });

  countableTasksById.forEach((task) => {
    const candidateGoalIndexes = new Set<number>();
    const notebookId = typeof task.notebookId === 'string' ? task.notebookId.trim() : '';
    const rootId = typeof task.rootId === 'string' ? task.rootId.trim() : '';
    if (notebookId && rootId) {
      addCandidateGoalIndexes(candidateGoalIndexes, documentGoalIndexes.get(buildDocumentKey(notebookId, rootId)));
      addCandidateGoalIndexes(candidateGoalIndexes, pathScopeGoalIndexesByNotebook.get(notebookId));
    }
    [task.id, task.taskId, task.blockId, task.sourceBlockId, task.repeatSeriesId].forEach((id) => {
      addCandidateGoalIndexes(candidateGoalIndexes, directTaskGoalIndexes.get(typeof id === 'string' ? id.trim() : ''));
    });

    candidateGoalIndexes.forEach((goalIndex) => {
      if (!isTaskInGoalScope(goals[goalIndex], task)) return;
      totals[goalIndex].totalTasks += 1;
      if (task.status === 'completed') {
        totals[goalIndex].completedTasks += 1;
      }
    });
  });

  const todayKey = goalDateKey();
  const habitsById = new Map(habits.map(habit => [habit.id, habit]));

  const summaries = goals.map((goal, goalIndex) => {
    const documentKeys = buildGoalDocumentKeys(goal);
    const taskMemberIds = buildGoalTaskMemberIds(goal);
    const { totalTasks, completedTasks } = totals[goalIndex];

    const mode = goal.progressMode || 'tasks';
    const habit = mode === 'habit' ? habitsById.get(goal.habitId || '') : undefined;
    const habitProgress = mode === 'habit' ? getGoalHabitProgress(goal, habit, todayKey) : null;
    const matchingSessions = mode === 'focus' ? goalFocusSessions(goal, tasks, focusSessions) : [];
    const focusMinutes = matchingSessions.reduce((sum, record) => sum + record.minutes, 0);
    const todayFocusMinutes = matchingSessions.filter(record => record.date === todayKey).reduce((sum, record) => sum + record.minutes, 0);
    const unitMinutes = goalFocusUnitMinutes(goal);
    const progressCurrent = mode === 'manual'
      ? Math.max(0, Number(goal.progressCurrent) || 0)
      : mode === 'focus' ? focusMinutes / unitMinutes : habitProgress ? habitProgress.current : completedTasks;
    const progressTarget = mode !== 'tasks'
      ? Math.max(0, Number(goal.progressTarget) || 0)
      : totalTasks;
    const progressPercent = progressTarget > 0
      ? Math.max(0, Math.min(100, Math.round((progressCurrent / progressTarget) * 100)))
      : 0;
    const todayProgress = mode === 'manual'
      ? (goal.progressEntries || []).filter(entry => entry.date === todayKey).reduce((sum, entry) => sum + entry.value, 0)
      : mode === 'focus' ? todayFocusMinutes / unitMinutes : habitProgress ? habitProgress.todayProgress : 0;
    const status: GoalProgressStatus = mode !== 'tasks'
      ? (progressTarget <= 0 || (mode === 'habit' && !habit) ? 'empty' : progressCurrent >= progressTarget ? 'completed' : 'in-progress')
        : totalTasks === 0
          ? 'empty'
          : (completedTasks >= totalTasks ? 'completed' : 'in-progress');
    return {
      goal,
      totalTasks,
      completedTasks,
      progressPercent,
      status,
      documentCount: documentKeys.length,
      taskMemberCount: taskMemberIds.length,
      progressCurrent,
      progressTarget,
      progressUnit: mode === 'habit' ? (goal.habitProgressMetric === 'checkins' ? 'checkins' : 'days') : goal.progressUnit,
      todayProgress,
      focusMinutes,
      subgoals: [] as GoalProgressSummary[],
      derivedFromSubgoals: false,
      habitMissing: mode === 'habit' && !habit
    };
  });

  const summaryById = new Map(summaries.map(summary => [summary.goal.id, summary]));
  summaries.forEach(summary => {
    const parentId = summary.goal.parentGoalId;
    const parent = parentId ? summaryById.get(parentId) : undefined;
    if (parent) parent.subgoals.push(summary);
  });

  summaries.forEach(summary => {
    if (summary.subgoals.length === 0) return;
    const children = summary.subgoals;
    const first = children[0];
    summary.derivedFromSubgoals = true;
    // Keep excess progress on the child; it cannot fulfill a sibling's target.
    summary.progressCurrent = children.reduce((sum, child) => sum + Math.min(child.progressCurrent, child.progressTarget), 0);
    summary.progressTarget = children.reduce((sum, child) => sum + child.progressTarget, 0);
    summary.todayProgress = children.reduce((sum, child) => sum + child.todayProgress, 0);
    summary.focusMinutes = children.reduce((sum, child) => sum + child.focusMinutes, 0);
    summary.progressUnit = first.progressUnit;
    // Incompatible units have equal weight; cap each child's contribution so
    // an over-completed child cannot conceal another child's unfinished work.
    const unitKey = (child: GoalProgressSummary) => `${child.goal.progressMode || 'tasks'}:${child.progressUnit || ''}`;
    if (children.some(child => unitKey(child) !== unitKey(first))) {
      const ratio = children.reduce((sum, child) => sum + (child.progressTarget > 0
        ? Math.min(1, child.progressCurrent / child.progressTarget) : 0), 0) / children.length;
      summary.progressCurrent = Math.round(ratio * 10000) / 100;
      summary.progressTarget = 100;
      summary.progressUnit = '%';
      summary.todayProgress = children.reduce((sum, child) => sum + (child.progressTarget > 0
        ? child.todayProgress / child.progressTarget * 100 / children.length : 0), 0);
    }
    summary.totalTasks = children.reduce((sum, child) => sum + child.totalTasks, 0);
    summary.completedTasks = children.reduce((sum, child) => sum + child.completedTasks, 0);
    summary.documentCount = 0;
    summary.taskMemberCount = 0;
    summary.progressPercent = summary.progressTarget > 0
      ? Math.max(0, Math.min(100, Math.round((summary.progressCurrent / summary.progressTarget) * 100)))
      : 0;
    summary.status = summary.progressTarget <= 0
      ? 'empty'
      : children.every(child => child.status === 'completed') ? 'completed' : 'in-progress';
  });

  return summaries;
}
