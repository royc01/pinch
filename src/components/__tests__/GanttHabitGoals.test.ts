import { flushPromises, shallowMount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Habit } from '@/api';
import type { Goal } from '@/goalRepository';
import { eventBus, Events } from '@/utils/eventBus';

vi.mock('@/main', () => ({ usePlugin: () => null }));
vi.mock('@/api', () => ({ TaskRepository: { getBlockTasks: vi.fn().mockResolvedValue([]) } }));
import GanttView from '../GanttView.vue';

describe('habit goals in Gantt', () => {
  let wrapper: ReturnType<typeof shallowMount> | undefined;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 14, 12));
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  });
  afterEach(() => { wrapper?.unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('shows task-free habit subgoals, weekly quotas and cumulative progress, and refreshes after undo', async () => {
    const parent: Goal = { id: 'health', name: 'Health', members: [] };
    const child: Goal = { id: 'exercise', name: 'Exercise', parentGoalId: 'health', members: [], progressMode: 'habit', habitId: 'h', progressTarget: 8, habitStartDate: '2026-10-01', habitEndDate: '2026-10-31' };
    const habit = { id: 'h', name: 'Running', frequency: 'weekly2', timesPerDay: 1, createdAt: '2026-10-01', calendar: [{ date: '2026-10-12', completed: true, completedCount: 1 }] } as Habit;
    wrapper = shallowMount(GanttView, { props: { tasks: [], goals: [parent, child], habits: [habit], groupMode: 'goal' } });
    await flushPromises();
    const sections = wrapper.findAll('.gantt-sidebar .gantt-section-label');
    expect(sections.map(section => section.find('.gantt-row-title').text())).toEqual(['Health', 'Exercise']);
    expect(sections[1].classes()).toContain('is-goal-subgoal');
    expect(sections[1].attributes('style')).toContain('--gantt-goal-indent: 22px');
    expect(sections[1].text()).toContain('1/8');
    const currentWeek = () => wrapper!.findAll('.gantt-habit-week').find(bar => bar.attributes('aria-label')?.includes('2026-10-12 ~ 2026-10-18'))!;
    expect(currentWeek().text()).toContain('1/2');
    expect(currentWeek().classes()).not.toContain('completed');
    const requested = vi.fn();
    const unsubscribe = eventBus.on(Events.HABIT_TRACKER_PANEL_OPEN_REQUEST, requested);
    await currentWeek().trigger('click');
    expect(requested).toHaveBeenCalledWith({ target: 'habit-detail', habitId: 'h' });
    unsubscribe();
    await wrapper.setProps({ habits: [{ ...habit, calendar: [] }] });
    expect(currentWeek().text()).toContain('0/2');
    await wrapper.find('.gantt-sidebar .gantt-section-label').trigger('click');
    expect(wrapper.findAll('.gantt-sidebar .gantt-section-label')).toHaveLength(1);
    await wrapper.find('.gantt-sidebar .gantt-section-label').trigger('click');
    expect(wrapper.findAll('.gantt-sidebar .gantt-section-label')).toHaveLength(2);
  });
});
