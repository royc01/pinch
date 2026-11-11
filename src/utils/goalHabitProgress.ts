import type { Habit } from '@/api';
import type { Goal } from '@/goalRepository';
import { getWeekStart, getWeeklyTarget } from '@/composables/useHabitUtils';
import { getHabitRecordProgress } from '@/utils/personalStatsHabitProgress';
import { goalDateKey, isGoalProgressDate } from '@/utils/goalProgressValues';

/** Count saved check-ins, including backfills. Pausing a habit never erases history. */
export function getGoalHabitProgress(goal: Goal, habit?: Habit, today = goalDateKey()) {
  let current = 0;
  let todayProgress = 0;
  const seen = new Set<string>();
  for (const entry of habit?.calendar || []) {
    const key = entry.date;
    if (seen.has(key) || !isGoalProgressDate(key) || key > today
      || (goal.habitStartDate && key < goal.habitStartDate)
      || (goal.habitEndDate && key > goal.habitEndDate)) continue;
    seen.add(key);
    const progress = getHabitRecordProgress(habit!, entry);
    const value = goal.habitProgressMetric === 'checkins' ? progress.completed : Number(progress.fulfilled);
    current += value;
    if (key === today) todayProgress += value;
  }
  return { current, todayProgress };
}

export interface GoalHabitWeek {
  start: Date;
  end: Date;
  completed: number;
  target: number;
}

/** Weekly habits target fulfilled days, independently of the goal's cumulative metric. */
export function buildGoalHabitWeeks(goal: Goal, habit: Habit, visibleStart: Date, visibleEnd: Date, today = goalDateKey()): GoalHabitWeek[] {
  if (!habit.frequency.startsWith('weekly')) return [];
  const result: GoalHabitWeek[] = [];
  for (let start = getWeekStart(visibleStart); start <= visibleEnd; start = addDays(start, 7)) {
    const end = addDays(start, 6);
    if ((goal.habitStartDate && goalDateKey(end) < goal.habitStartDate)
      || (goal.habitEndDate && goalDateKey(start) > goal.habitEndDate)
      || (habit.createdAt && goalDateKey(end) < habit.createdAt.slice(0, 10)
        && !habit.calendar.some(entry => entry.date >= goalDateKey(start) && entry.date <= goalDateKey(end)))) continue;
    const completed = getGoalHabitProgress({ ...goal, habitProgressMetric: 'days',
      habitStartDate: maxKey(goal.habitStartDate, goalDateKey(start)),
      habitEndDate: minKey(goal.habitEndDate, goalDateKey(end)) }, habit, today).current;
    result.push({ start, end, completed, target: getWeeklyTarget(habit.frequency) });
  }
  return result;
}

function addDays(date: Date, count: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() + count);
  return result;
}
function maxKey(bound: string | undefined, key: string) { return bound && bound > key ? bound : key; }
function minKey(bound: string | undefined, key: string) { return bound && bound < key ? bound : key; }
