import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import type { FocusSessionRecord, Habit, Task } from '@/api';
import { eventBus, Events } from '@/utils/eventBus';
import type { Goal } from '@/goalRepository';
import { buildGoalWeeklyProgress } from '@/utils/personalStatsGoalActions';
import { goalDateKey } from '@/utils/goalProgressValues';

const mocks = vi.hoisted(() => ({ getBlockTasks: vi.fn(), getHabits: vi.fn(), getFocusTimerData: vi.fn(), loadGoals: vi.fn(), loadGoalScopeDocuments: vi.fn() }));
vi.mock('@/api', () => ({ TaskRepository: { getBlockTasks: mocks.getBlockTasks }, getHabits: mocks.getHabits, getFocusTimerData: mocks.getFocusTimerData }));
vi.mock('@/goalRepository', () => ({ loadGoals: mocks.loadGoals, saveGoals: vi.fn(), updateGoalTaskMembership: vi.fn(), upsertGoal: vi.fn() }));
vi.mock('@/utils/goalScopeDocuments', () => ({ loadGoalScopeDocuments: mocks.loadGoalScopeDocuments }));

import { useGoals } from './useGoals';

describe('useGoals workbench history', () => {
  let wrapper: ReturnType<typeof mount> | undefined;
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadGoalScopeDocuments.mockResolvedValue([]);
    mocks.getFocusTimerData.mockReset().mockResolvedValue({ sessionRecords: [], dailyRecords: [] });
    mocks.getHabits.mockReset().mockResolvedValue([]);
  });
  afterEach(() => { wrapper?.unmount(); wrapper = undefined; vi.useRealTimers(); });

  it('loads and refreshes manual and task goals without reading habit storage', async () => {
    vi.useFakeTimers();
    const goals: Goal[] = [
      { id: 'manual', name: 'Read', members: [], progressMode: 'manual', progressCurrent: 3, progressTarget: 10 },
      { id: 'tasks', name: 'Tasks', members: [{ notebookId: 'nb', documentId: 'doc' }] }
    ];
    mocks.loadGoals.mockResolvedValue(goals);
    mocks.getBlockTasks.mockResolvedValue([{ id: 'done', type: 'block', notebookId: 'nb', rootId: 'doc', status: 'completed' } as Task]);
    mocks.getHabits.mockRejectedValue(new Error('habit storage unavailable'));
    let model!: ReturnType<typeof useGoals>;
    wrapper = mount(defineComponent({ setup() { model = useGoals(); return () => null; } }));
    await flushPromises();
    expect(model.goalItems.value.map(goal => goal.id)).toEqual(['manual', 'tasks']);
    expect(model.goalItems.value[0].progressCurrent).toBe(3);
    expect(model.goalItems.value[1]).toMatchObject({ totalTasks: 1, completedTasks: 1, status: 'completed' });
    mocks.loadGoals.mockResolvedValue([{ ...goals[0], progressCurrent: 4 }, goals[1]]);
    await model.refreshGoalProgress();
    expect(model.goalItems.value[0].progressCurrent).toBe(4);
    expect(model.goalsError.value).toBe('');
    expect(model.goalsLoading.value).toBe(false);
    expect(mocks.getHabits).not.toHaveBeenCalled();
  });

  it('keeps unrelated goals available on initial habit failure and recovers on a later read', async () => {
    vi.useFakeTimers();
    mocks.loadGoals.mockResolvedValue([
      { id: 'manual', name: 'Read', members: [], progressMode: 'manual', progressCurrent: 3, progressTarget: 10 },
      { id: 'habit', name: 'Exercise', members: [], progressMode: 'habit', habitId: 'initial-failure-habit', progressTarget: 2 },
      { id: 'tasks', name: 'Tasks', members: [{ notebookId: 'nb', documentId: 'doc' }] }
    ]);
    mocks.getBlockTasks.mockResolvedValue([{ id: 'done', type: 'block', notebookId: 'nb', rootId: 'doc', status: 'completed' } as Task]);
    mocks.getHabits.mockRejectedValue(new Error('habit storage unavailable'));
    let model!: ReturnType<typeof useGoals>;
    wrapper = mount(defineComponent({ setup() { model = useGoals(); return () => null; } }));
    await flushPromises();
    expect(model.goalItems.value.map(goal => goal.id)).toEqual(['manual', 'habit', 'tasks']);
    expect(model.goalItems.value[0].progressCurrent).toBe(3);
    expect(model.goalItems.value[2]).toMatchObject({ totalTasks: 1, completedTasks: 1, status: 'completed' });
    expect(model.goalsError.value).toContain('habit storage unavailable');
    expect(model.goalsLoading.value).toBe(false);
    const habit = { id: 'initial-failure-habit', timesPerDay: 1, calendar: [{ date: goalDateKey(), completed: true }] } as Habit;
    mocks.getHabits.mockResolvedValue([habit]);
    await model.loadGoalsData();
    expect(model.goalItems.value[1]).toMatchObject({ progressCurrent: 1, habitMissing: false });
    expect(model.goalsError.value).toBe('');
  });

  it('retains the last habit snapshot while publishing other progress and ignores stale habit failures', async () => {
    vi.useFakeTimers();
    const goals: Goal[] = [
      { id: 'manual', name: 'Read', members: [], progressMode: 'manual', progressCurrent: 3, progressTarget: 10 },
      { id: 'habit', name: 'Exercise', members: [], progressMode: 'habit', habitId: 'retained-habit', progressTarget: 2 }
    ];
    const habit = { id: 'retained-habit', timesPerDay: 1, calendar: [{ date: '2020-01-01', completed: true }] } as Habit;
    mocks.loadGoals.mockResolvedValue(goals);
    mocks.getBlockTasks.mockResolvedValue([]);
    mocks.getHabits.mockResolvedValue([habit]);
    let model!: ReturnType<typeof useGoals>;
    wrapper = mount(defineComponent({ setup() { model = useGoals(); return () => null; } }));
    await vi.advanceTimersByTimeAsync(0);
    await flushPromises();
    mocks.loadGoals.mockResolvedValue([{ ...goals[0], progressCurrent: 4 }, goals[1]]);
    mocks.getHabits.mockRejectedValueOnce(new Error('habit storage unavailable'));
    await expect(model.refreshGoalProgress()).resolves.toBeUndefined();
    expect(model.goalItems.value.map(goal => goal.progressCurrent)).toEqual([4, 1]);
    expect(model.goalsError.value).toContain('habit storage unavailable');
    let rejectOlder!: (error: Error) => void;
    mocks.loadGoals.mockResolvedValue([{ ...goals[0], progressCurrent: 5 }, goals[1]]);
    mocks.getHabits.mockImplementationOnce(() => new Promise((_, reject) => { rejectOlder = reject; }));
    const pending = model.refreshGoalProgress();
    await flushPromises();
    expect(model.goalItems.value.map(goal => goal.progressCurrent)).toEqual([5, 1]);
    eventBus.emit(Events.HABITS_UPDATED, { habits: [{ ...habit, calendar: [...habit.calendar, { date: goalDateKey(), completed: true }] }] });
    rejectOlder(new Error('obsolete habit failure'));
    await pending;
    expect(model.goalItems.value.map(goal => goal.progressCurrent)).toEqual([5, 2]);
    expect(model.goalsError.value).toBe('');
  });

  it('updates habit goals on check-in, backfill and undo without scanning tasks, ignoring stale reads', async () => {
    mocks.loadGoals.mockResolvedValue([{ id: 'exercise', name: 'Exercise', members: [], progressMode: 'habit', habitId: 'h', progressTarget: 2 }]);
    mocks.getBlockTasks.mockResolvedValue([]);
    const habit = { id: 'h', name: 'Exercise', timesPerDay: 1, calendar: [] } as unknown as Habit;
    mocks.getHabits.mockResolvedValue([habit]);
    let model!: ReturnType<typeof useGoals>;
    wrapper = mount(defineComponent({ setup() { model = useGoals(); return () => null; } }));
    await flushPromises();
    await new Promise(resolve => setTimeout(resolve, 10));
    await flushPromises();
    const taskReads = mocks.getBlockTasks.mock.calls.length;
    let resolveOld!: (habits: Habit[]) => void;
    mocks.getHabits.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    const pending = model.refreshGoalProgress();
    await flushPromises();
    const updated = { ...habit, calendar: [{ date: goalDateKey(), completed: true }, { date: '2020-01-01', completed: true }] };
    eventBus.emit(Events.HABITS_UPDATED, { habits: [updated] });
    expect(model.goalItems.value[0]).toMatchObject({ progressCurrent: 2, todayProgress: 1, status: 'completed' });
    resolveOld([habit]);
    await pending;
    expect(model.goalItems.value[0].progressCurrent).toBe(2);
    eventBus.emit(Events.HABITS_UPDATED, { habits: [{ ...updated, calendar: [{ date: '2020-01-01', completed: true }] }] });
    expect(model.goalItems.value[0]).toMatchObject({ progressCurrent: 1, todayProgress: 0, status: 'in-progress' });
    mocks.getHabits.mockRejectedValueOnce(new Error('habit storage unavailable'));
    eventBus.emit(Events.HABITS_UPDATED);
    await flushPromises();
    expect(model.goalItems.value[0].progressCurrent).toBe(1);
    expect(model.goalsError.value).toContain('habit storage unavailable');
    expect(mocks.getBlockTasks).toHaveBeenCalledTimes(taskReads);
  });

  it('refreshes direct goal sessions on completion and ignores an older delayed focus read', async () => {
    mocks.loadGoals.mockResolvedValue([{ id: 'focus', name: 'Study', members: [], progressMode: 'focus', progressUnit: 'hours', progressTarget: 1 }]);
    mocks.getBlockTasks.mockResolvedValue([]);
    let model!: ReturnType<typeof useGoals>;
    wrapper = mount(defineComponent({ setup() { model = useGoals(); return () => null; } }));
    await flushPromises();
    await new Promise(resolve => setTimeout(resolve, 10));
    await flushPromises();
    let resolveOlder!: (data: { sessionRecords: FocusSessionRecord[] }) => void;
    mocks.getFocusTimerData.mockImplementationOnce(() => new Promise(resolve => { resolveOlder = resolve; }));
    window.dispatchEvent(new CustomEvent('pinch-focus-session'));
    const record: FocusSessionRecord = { id: 'direct', date: goalDateKey(), minutes: 75, timestamp: Date.now(), targetType: 'goal', targetId: 'focus' };
    mocks.getFocusTimerData.mockResolvedValueOnce({ sessionRecords: [record], dailyRecords: [] });
    window.dispatchEvent(new CustomEvent('pinch-focus-session'));
    await flushPromises();
    expect(model.goalItems.value[0]).toMatchObject({ progressCurrent: 1.25, todayProgress: 1.25, progressPercent: 100, status: 'completed' });
    resolveOlder({ sessionRecords: [] });
    await flushPromises();
    expect(model.goalItems.value[0].status).toBe('completed');
  });

  it('resets today at local midnight while retaining cumulative manual progress', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 14, 23, 59, 59));
    mocks.loadGoals.mockResolvedValue([{ id: 'manual', name: 'Read', members: [], progressMode: 'manual', progressCurrent: 3, progressTarget: 10, progressEntries: [{ id: 'today', date: '2026-10-14', value: 3, createdAt: '2026-10-14T00:00:00Z' }] }]);
    mocks.getBlockTasks.mockResolvedValue([]);
    let model!: ReturnType<typeof useGoals>;
    wrapper = mount(defineComponent({ setup() { model = useGoals(); return () => null; } }));
    await flushPromises();
    expect(model.goalItems.value[0].todayProgress).toBe(3);
    await vi.advanceTimersByTimeAsync(1100);
    expect(model.goalItems.value[0]).toMatchObject({ progressCurrent: 3, todayProgress: 0 });
  });

  it('retains archived completions for weekly history while excluding them from active goal progress', async () => {
    const goal: Goal = { id: 'g', name: 'Goal', members: [{ notebookId: 'nb', documentId: 'doc' }] };
    const now = new Date(2026, 9, 8, 12);
    const base: Task = { id: 'open', blockId: 'open', type: 'block', title: 'Task', status: 'pending', priority: 'none', tags: [], notebookId: 'nb', rootId: 'doc', createdAt: '2026-10-01', updatedAt: '2026-10-08' };
    const tasks: Task[] = [base,
      { ...base, id: 'done', blockId: 'done', status: 'completed', completedAt: new Date(2026, 9, 7, 12).toISOString() },
      { ...base, id: 'archived', blockId: 'archived', status: 'completed', archived: true, completedAt: new Date(2026, 9, 8, 10).toISOString() }
    ];
    mocks.loadGoals.mockResolvedValue([goal]);
    mocks.getBlockTasks.mockImplementation(async (_useCache, scope) => scope?.includeArchived ? tasks : tasks.filter(task => !task.archived));
    let model!: ReturnType<typeof useGoals>;
    wrapper = mount(defineComponent({ setup() { model = useGoals(); return () => null; } }));
    await flushPromises();
    expect(model.goalTasks.value).toHaveLength(3);
    expect(model.goalItems.value[0]).toMatchObject({ totalTasks: 2, completedTasks: 1, remainingTasks: 1, progressPercent: 50, status: 'in-progress' });
    const history = buildGoalWeeklyProgress(model.goalItems.value, model.goalTasks.value, '2026-10-08', now);
    expect(history.taskCount).toBe(2);
    expect(history.entries[0].tasks[0].archived).toBe(true);
    await model.refreshGoalDocuments();
    expect(model.goalTasks.value).toHaveLength(3);
    expect(buildGoalWeeklyProgress(model.goalItems.value, model.goalTasks.value, '2026-10-08', now).taskCount).toBe(2);
  });
});
