import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Goal, GoalProgressEntry } from './goalRepository';
import { buildGoalProgressSummaries } from './utils/goalProgress';

const plugin = vi.hoisted(() => ({ loadData: vi.fn(), saveData: vi.fn() }));
vi.mock('./main', () => ({ usePlugin: () => plugin }));
vi.mock('@/main', () => ({ usePlugin: () => plugin }));
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const entry = (id: string, value: number, date = '2026-10-01'): GoalProgressEntry => ({ id, value, date, createdAt: '2026-10-01T00:00:00.000Z' });
let stored: { version: number; goals: Goal[] };

beforeEach(() => {
  vi.resetModules();
  stored = { version: 4, goals: [{ id: 'g', name: 'Read', members: [], progressMode: 'manual', progressCurrent: 5, progressTarget: 10 }] };
  plugin.loadData.mockReset().mockImplementation(async () => clone(stored));
  plugin.saveData.mockReset().mockImplementation(async (_key, data) => { stored = clone(data); });
});

describe('goal progress storage mutations', () => {
  it('persists a habit subgoal and rejects a reversed range without overwriting storage', async () => {
    const { saveGoals, loadGoals } = await import('./goalRepository');
    const child: Goal = { id: 'habit', name: 'Exercise', parentGoalId: 'g', members: [], progressMode: 'habit', habitId: 'h', habitProgressMetric: 'checkins', progressTarget: 8, habitStartDate: '2026-10-01', habitEndDate: '2026-10-31' };
    await saveGoals([...stored.goals, child]);
    expect((await loadGoals({ strict: true }))[1]).toMatchObject(child);
    const writes = plugin.saveData.mock.calls.length;
    await expect(saveGoals([stored.goals[0], { ...child, habitEndDate: '2026-09-01' }])).rejects.toThrow('Invalid habit date range');
    expect(plugin.saveData).toHaveBeenCalledTimes(writes);
  });
  it('keeps concurrent increments and the existing value without history', async () => {
    const { mutateGoalProgress, loadGoals } = await import('./goalRepository');
    await Promise.all([
      mutateGoalProgress('g', { type: 'record', entry: entry('a', 2.5) }),
      mutateGoalProgress('g', { type: 'record', entry: entry('b', 4) })
    ]);
    const [goal] = await loadGoals();
    expect(goal.progressCurrent).toBe(11.5);
    expect(goal.progressEntries?.map(item => item.id)).toEqual(['a', 'b']);
    expect(buildGoalProgressSummaries([goal], [])[0]).toMatchObject({ status: 'completed', progressPercent: 100 });
    await mutateGoalProgress('g', { type: 'remove', entryId: 'b' });
    expect(buildGoalProgressSummaries(await loadGoals(), [])[0]).toMatchObject({ status: 'in-progress', progressCurrent: 7.5 });
  });

  it('retries a failed write with the same ID without duplicating an applied write', async () => {
    const { mutateGoalProgress } = await import('./goalRepository');
    plugin.saveData.mockImplementationOnce(async (_key, data) => { stored = clone(data); throw new Error('response lost'); });
    const mutation = { type: 'record' as const, entry: entry('retry', 3) };
    await expect(mutateGoalProgress('g', mutation)).rejects.toThrow('response lost');
    await mutateGoalProgress('g', mutation);
    expect(stored.goals[0].progressCurrent).toBe(8);
    expect(stored.goals[0].progressEntries).toHaveLength(1);
    expect(plugin.saveData).toHaveBeenCalledTimes(1);
  });

  it('allows retry when a write failed before applying', async () => {
    const { mutateGoalProgress } = await import('./goalRepository');
    plugin.saveData.mockRejectedValueOnce(new Error('offline'));
    const mutation = { type: 'record' as const, entry: entry('retry', 3) };
    await expect(mutateGoalProgress('g', mutation)).rejects.toThrow('offline');
    await mutateGoalProgress('g', mutation);
    expect(stored.goals[0].progressCurrent).toBe(8);
  });

  it('edits date, decimal quantity and note, then persists pause/resume across reload', async () => {
    let repository = await import('./goalRepository');
    await repository.mutateGoalProgress('g', { type: 'record', entry: entry('a', 2) });
    await repository.mutateGoalProgress('g', { type: 'edit', entry: { ...entry('a', 4.25, '2026-09-30'), note: 'Chapter 2' } });
    await repository.mutateGoalProgress('g', { type: 'pause', paused: true });
    vi.resetModules();
    repository = await import('./goalRepository');
    const [goal] = await repository.loadGoals();
    expect(goal).toMatchObject({ paused: true, progressCurrent: 9.25, progressTarget: 10 });
    expect(goal.progressEntries).toEqual([{ ...entry('a', 4.25, '2026-09-30'), note: 'Chapter 2' }]);
    await repository.mutateGoalProgress('g', { type: 'pause', paused: false });
    await repository.mutateGoalProgress('g', { type: 'remove', entryId: 'a' });
    expect(stored.goals[0]).toMatchObject({ progressCurrent: 5, progressEntries: [] });
    expect(stored.goals[0].paused).toBeFalsy();
  });

  it('preserves signed legacy adjustments without making progress negative', async () => {
    stored.goals[0] = { ...stored.goals[0], progressCurrent: 2, progressEntries: [entry('positive', 3), entry('negative', -1)] };
    const { mutateGoalProgress } = await import('./goalRepository');
    await expect(mutateGoalProgress('g', { type: 'remove', entryId: 'positive' })).rejects.toThrow('negative');
    expect(plugin.saveData).not.toHaveBeenCalled();
    await mutateGoalProgress('g', { type: 'remove', entryId: 'negative' });
    expect(stored.goals[0].progressCurrent).toBe(3);
  });

  it('persists unit decrements without removing history and rejects a decrement below zero', async () => {
    stored.goals[0].progressEntries = [entry('original', 5)];
    const { mutateGoalProgress, loadGoals } = await import('./goalRepository');
    await mutateGoalProgress('g', { type: 'record', entry: entry('minus', -1) });
    expect((await loadGoals())[0]).toMatchObject({ progressCurrent: 4, progressEntries: [entry('original', 5), entry('minus', -1)] });
    await mutateGoalProgress('g', { type: 'record', entry: entry('plus', 1) });
    expect(stored.goals[0].progressCurrent).toBe(5);
    expect(stored.goals[0].progressEntries).toHaveLength(3);
    await mutateGoalProgress('g', { type: 'record', entry: entry('to-zero', -5) });
    const writes = plugin.saveData.mock.calls.length;
    await expect(mutateGoalProgress('g', { type: 'record', entry: entry('below-zero', -1) })).rejects.toThrow('negative');
    expect(stored.goals[0].progressCurrent).toBe(0);
    expect(plugin.saveData).toHaveBeenCalledTimes(writes);
  });

  it('preserves newly recorded progress when an older settings form saves', async () => {
    const { loadGoals, mutateGoalProgress, saveGoals } = await import('./goalRepository');
    const settings = await loadGoals();
    await mutateGoalProgress('g', { type: 'record', entry: entry('new', 2) });
    await mutateGoalProgress('g', { type: 'pause', paused: true });
    settings[0].progressTarget = 20;
    await saveGoals(settings, { preserveProgress: true });
    expect(stored.goals[0]).toMatchObject({ progressTarget: 20, progressCurrent: 7, paused: true });
    expect(stored.goals[0].progressEntries).toHaveLength(1);
  });

  it('rejects corrupt storage and impossible dates without writing', async () => {
    const { mutateGoalProgress } = await import('./goalRepository');
    await expect(mutateGoalProgress('g', { type: 'record', entry: entry('bad', 2, '2026-02-30') })).rejects.toThrow('Invalid');
    stored.goals[0].progressEntries = [entry('corrupt', Number.NaN)];
    await expect(mutateGoalProgress('g', { type: 'pause', paused: true })).rejects.toThrow('Invalid');
    expect(plugin.saveData).not.toHaveBeenCalled();
  });

  it('migrates version 3 without changing task progress semantics', async () => {
    stored = { version: 3, goals: [{ id: 'old', name: 'Legacy', members: [] }] };
    const { loadGoals } = await import('./goalRepository');
    const [goal] = await loadGoals();
    expect(stored.version).toBe(5);
    expect(goal.progressMode).toBe('tasks');
    expect(buildGoalProgressSummaries([goal], [])[0].status).toBe('empty');
  });
});
