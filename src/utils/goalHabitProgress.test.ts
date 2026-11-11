import { describe, expect, it } from 'vitest';
import type { Habit } from '@/api';
import type { Goal } from '@/goalRepository';
import { buildGoalHabitWeeks, getGoalHabitProgress } from './goalHabitProgress';
import { buildGoalProgressSummaries } from './goalProgress';

const goal: Goal = { id: 'exercise', name: 'Exercise', members: [], progressMode: 'habit', habitId: 'h', progressTarget: 4, habitStartDate: '2026-10-12', habitEndDate: '2026-10-18' };
const habit: Habit = { id: 'h', name: 'Exercise', difficulty: 'easy', frequency: 'weekly2', timesPerDay: 2, completionMode: 'atLeast', completedToday: false, currentStreak: 0, totalCompletions: 0, createdAt: '2026-10-01', isPaused: true,
  calendar: [
    { date: '2026-10-11', completed: true, completedCount: 2 },
    { date: '2026-10-12', completed: true, completedCount: 3, targetCount: 2 },
    { date: '2026-10-13', completed: false, completedCount: 1 },
    { date: '2026-10-18', completed: true },
    { date: '2026-10-19', completed: true, completedCount: 2 },
  ] };

describe('habit goal progress', () => {
  it('counts inclusive range boundaries, legacy records and individual check-ins while retaining paused habit history', () => {
    expect(getGoalHabitProgress(goal, habit, '2026-10-18')).toEqual({ current: 2, todayProgress: 1 });
    expect(getGoalHabitProgress({ ...goal, habitProgressMetric: 'checkins' }, habit, '2026-10-18')).toEqual({ current: 6, todayProgress: 2 });
    expect(getGoalHabitProgress({ ...goal, habitStartDate: undefined, habitEndDate: undefined }, habit, '2026-10-13')).toEqual({ current: 2, todayProgress: 0 });
  });

  it('recomputes after backfill and undo, and does not double-count duplicate calendar dates', () => {
    const backfilled = { ...habit, calendar: [...habit.calendar, { date: '2026-10-14', completed: true, completedCount: 2 }] };
    expect(getGoalHabitProgress(goal, backfilled, '2026-10-18').current).toBe(3);
    const undone = { ...backfilled, calendar: backfilled.calendar.filter(day => day.date !== '2026-10-12') };
    expect(getGoalHabitProgress(goal, undone, '2026-10-18').current).toBe(2);
    expect(getGoalHabitProgress(goal, { ...habit, calendar: [...habit.calendar, habit.calendar[1]] }, '2026-10-18').current).toBe(2);
  });

  it('renders Monday to Sunday weekly quotas by fulfilled days, without assigning specific weekdays', () => {
    const weeks = buildGoalHabitWeeks({ ...goal, habitEndDate: '2026-10-25', habitProgressMetric: 'checkins' }, habit, new Date(2026, 9, 12), new Date(2026, 9, 25), '2026-10-13');
    expect(weeks.map(week => [week.start.getDay(), week.end.getDay(), week.completed, week.target])).toEqual([[1, 0, 1, 2], [1, 0, 0, 2]]);
  });

  it('marks missing linked habits and aggregates mixed units by capped completion proportion', () => {
    const parent: Goal = { id: 'parent', name: 'Learning', members: [] };
    const children: Goal[] = [
      { ...goal, parentGoalId: parent.id, habitStartDate: undefined, habitEndDate: undefined, progressTarget: 4 },
      { id: 'book', name: 'Book', members: [], parentGoalId: parent.id, progressMode: 'manual', progressUnit: 'pages', progressCurrent: 300, progressTarget: 200 }
    ];
    // Use historical dates so the test is independent of the machine's timezone.
    const historicalHabit = { ...habit, calendar: [{ date: '2020-01-01', completed: true }, { date: '2020-01-02', completed: true }] };
    const summaries = buildGoalProgressSummaries([parent, ...children], [], [], [historicalHabit]);
    expect(summaries[0]).toMatchObject({ progressCurrent: 75, progressTarget: 100, progressPercent: 75, progressUnit: '%', status: 'in-progress' });
    expect(buildGoalProgressSummaries([goal], [])[0]).toMatchObject({ habitMissing: true, status: 'empty' });
  });
});
