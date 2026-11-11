import type { FocusSessionRecord, Task } from '@/api';
import type { Goal } from '@/goalRepository';
import { isTaskInGoalScope } from '@/utils/goalTaskMembership';

export function goalDateKey(date = new Date()): string {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export function isGoalProgressDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day, 12);
  return goalDateKey(date) === value;
}

export function goalFocusUnit(goal: Pick<Goal, 'progressUnit'>): 'minutes' | 'hours' {
  return /^(hours?|h|小时|时)$/i.test(goal.progressUnit?.trim() || '') ? 'hours' : 'minutes';
}

export function goalFocusUnitMinutes(goal: Pick<Goal, 'progressUnit'>): number {
  return goalFocusUnit(goal) === 'hours' ? 60 : 1;
}

export function goalDisplayUnit(
  goal: Pick<Goal, 'progressMode' | 'progressUnit' | 'habitProgressMetric'> & { derivedFromSubgoals?: boolean },
  t: (key: string) => string
): string {
  if (goal.derivedFromSubgoals) {
    if (goal.progressUnit === 'days') return t('goalPanel.dayUnit');
    if (goal.progressUnit === 'checkins') return t('goalPanel.checkinUnit');
    if (goal.progressUnit === 'hours' || goal.progressUnit === 'minutes') return t(goal.progressUnit === 'hours' ? 'goalPanel.hourUnit' : 'goalPanel.minuteUnit');
    return goal.progressUnit || '';
  }
  if (goal.progressMode === 'habit') return t(goal.habitProgressMetric === 'checkins' ? 'goalPanel.checkinUnit' : 'goalPanel.dayUnit');
  if (goal.progressMode === 'focus') return t(goalFocusUnit(goal) === 'hours' ? 'goalPanel.hourUnit' : 'goalPanel.minuteUnit');
  return goal.progressUnit || '';
}

export function formatGoalValue(value: number | undefined): string {
  return Number((value || 0).toFixed(2)).toString();
}

/** Select each session once, even if a task belongs to multiple scopes. */
export function goalFocusSessions(goal: Goal, tasks: Task[], records: FocusSessionRecord[]): FocusSessionRecord[] {
  // Archived tasks retain the time already invested in the goal.
  const members = tasks.filter(task => !task.isVirtual && isTaskInGoalScope(goal, task));
  const ids = new Set(members.flatMap(task => [task.id, task.taskId].filter(Boolean)));
  const blockIds = new Set(members.flatMap(task => [task.blockId, task.sourceBlockId].filter(Boolean)));
  const repeatPrefixes = members.filter(task => task.repeatSeriesId).map(task =>
    `repeat_${task.repeatSeriesId}_`.replace(/[^a-zA-Z0-9_-]/g, '_'));
  const seen = new Set<string>();
  return records.filter(record => {
    const matches = record.targetType === 'goal' && record.targetId === goal.id
      || record.targetType === 'task' && (
        !!record.targetId && (ids.has(record.targetId) || repeatPrefixes.some(prefix => record.targetId!.startsWith(prefix)))
        || !!record.targetBlockId && blockIds.has(record.targetBlockId));
    if (!matches || seen.has(record.id) || !Number.isFinite(record.minutes) || record.minutes <= 0) return false;
    seen.add(record.id);
    return true;
  });
}
