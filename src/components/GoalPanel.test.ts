import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { reactive, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import type { Task } from '@/api';
import type { GoalListItem } from '@/composables/useGoals';
import type { GoalProgressEntry } from '@/goalRepository';
import { eventBus, Events } from '@/utils/eventBus';
import { translate } from '@/composables/useI18n';
import { goalDateKey } from '@/utils/goalProgressValues';
import EmojiIcon from './EmojiIcon.vue';

const mocks = vi.hoisted(() => ({ model: null as any, settings: null as any, loadSettings: vi.fn(), updateSettings: vi.fn(), mutate: vi.fn(), addFocus: vi.fn(), editFocus: vi.fn(), deleteFocus: vi.fn(), openTask: vi.fn(), openBlock: vi.fn(), updateTaskMarkdown: vi.fn() }));
vi.mock('@/composables/useGoals', () => ({ useGoals: () => mocks.model }));
vi.mock('@/composables/useUserSettings', () => ({ useUserSettings: () => ({ data: mocks.settings, loadSettings: mocks.loadSettings, updateSettings: mocks.updateSettings }) }));
vi.mock('@/goalRepository', () => ({ mutateGoalProgress: mocks.mutate }));
vi.mock('@/api', () => ({ addFocusSession: mocks.addFocus, editFocusSessionRecord: mocks.editFocus, deleteFocusSessionRecord: mocks.deleteFocus, openBlockById: mocks.openBlock, getFocusTimerData: vi.fn().mockResolvedValue({ sessionRecords: [], dailyRecords: [] }) }));
vi.mock('@/utils/taskHelpers', () => ({ updateTaskMarkdown: mocks.updateTaskMarkdown }));
vi.mock('@/main', () => ({ openTaskViewByRequest: mocks.openTask, usePlugin: () => null }));
import GoalPanel from './GoalPanel.vue';

const manual = (): GoalListItem => ({ id: 'g', name: 'Read', members: [], progressMode: 'manual', progressCurrent: 0, progressTarget: 10, progressUnit: 'pages', progressEntries: [], documentCount: 0, taskMemberCount: 0, scopeCount: 0, documentSummary: '', totalTasks: 0, completedTasks: 0, remainingTasks: 0, progressPercent: 0, todayProgress: 0, status: 'in-progress' });
const goalTask = (id: string): Task => ({ id, blockId: `block-${id}`, type: 'block', title: id, status: 'pending', priority: 'none', tags: [], createdAt: '', updatedAt: '', subtasks: [{ id: `child-${id}`, nodeId: `block-child-${id}`, title: `Child ${id}`, status: 'pending', completed: false }] });
let wrapper: ReturnType<typeof mount>;
function render() { wrapper = mount(GoalPanel, { props: { show: true }, global: { stubs: { Teleport: true, Icon: true } } }); return wrapper; }
function button(label: string) { return wrapper.findAll('button').find(item => item.text() === translate(label))!; }
function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}
function publishManualRecord(goalId: string, entry: GoalProgressEntry): void {
  const update = (goal: GoalListItem): GoalListItem => {
    if (goal.id !== goalId) return { ...goal, subgoals: goal.subgoals?.map(update) };
    const progressCurrent = (goal.progressCurrent || 0) + entry.value;
    return {
      ...goal, progressCurrent, progressEntries: [...(goal.progressEntries || []), entry],
      todayProgress: (goal.todayProgress || 0) + entry.value,
      progressPercent: Math.min(100, Math.round(progressCurrent / goal.progressTarget! * 100)),
      status: progressCurrent >= goal.progressTarget! ? 'completed' : 'in-progress'
    };
  };
  mocks.model.goalItems.value = mocks.model.goalItems.value.map(update);
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.settings = reactive({ sidebar: { expandedGoalTaskListIds: [] as string[] } });
  mocks.loadSettings.mockResolvedValue(undefined);
  mocks.updateSettings.mockImplementation(async (section, updates) => { Object.assign(mocks.settings[section], updates); });
  mocks.model = { goalItems: ref([manual()]), goalTasks: ref([]), focusSessionRecords: ref([]), goalsLoading: ref(false), goalsError: ref(''), loadGoalsData: vi.fn(), refreshGoalProgress: vi.fn().mockResolvedValue(undefined) };
  mocks.mutate.mockResolvedValue([]);
  mocks.addFocus.mockResolvedValue(undefined);
  mocks.updateTaskMarkdown.mockResolvedValue('2026-11-05T00:00:00Z');
});
afterEach(() => wrapper?.unmount());

describe('goal progress interactions', () => {
  it('defaults task lists to collapsed and restores both expanded and collapsed choices on reopening', async () => {
    mocks.model.goalItems.value = [{ ...manual(), taskMembers: [{ taskId: 'first' }] }];
    mocks.model.goalTasks.value = [goalTask('first')];
    render();
    const toggle = () => wrapper.find('.goal-card-head > .goal-tasks-toggle');
    expect(toggle().attributes('aria-expanded')).toBe('false');
    expect(toggle().attributes('aria-label')).toBe(translate('goalPanel.expandTasks'));
    expect(toggle().classes()).toContain('ariaLabel');
    expect(toggle().attributes('title')).toBeUndefined();
    expect(wrapper.find('.goal-task-list').exists()).toBe(false);
    expect(wrapper.find('.goal-progress-row').exists()).toBe(true);

    await toggle().trigger('click');
    await flushPromises();
    expect(toggle().attributes('aria-expanded')).toBe('true');
    expect(toggle().attributes('aria-label')).toBe(translate('goalPanel.collapseTasks'));
    expect(wrapper.find('.goal-task-list').attributes('id')).toBe(toggle().attributes('aria-controls'));
    expect(wrapper.find('.task-card').exists()).toBe(true);
    expect(mocks.updateSettings).toHaveBeenLastCalledWith('sidebar', { expandedGoalTaskListIds: ['g'] });

    await wrapper.find('.task-card-expand-btn').trigger('click');
    await wrapper.setProps({ show: false });
    await wrapper.setProps({ show: true });
    expect(toggle().attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('.task-subtasks').exists()).toBe(true);
    wrapper.unmount();
    render();
    expect(toggle().attributes('aria-expanded')).toBe('true');

    await toggle().trigger('click');
    await flushPromises();
    expect(mocks.updateSettings).toHaveBeenLastCalledWith('sidebar', { expandedGoalTaskListIds: [] });
    wrapper.unmount();
    render();
    expect(toggle().attributes('aria-expanded')).toBe('false');
    expect(wrapper.find('.goal-task-list').exists()).toBe(false);
    expect(mocks.openBlock).not.toHaveBeenCalled();
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it('remembers each parent and subgoal task list independently while leaving subgoal progress visible', async () => {
    const parent: GoalListItem = {
      ...manual(), id: 'parent', taskMembers: [{ taskId: 'parent-task' }],
      subgoals: [{ ...manual(), id: 'child', parentGoalId: 'parent', taskMembers: [{ taskId: 'child-task' }] }]
    };
    mocks.model.goalItems.value = [parent, { ...manual(), id: 'other', taskMembers: [{ taskId: 'other-task' }] }];
    mocks.model.goalTasks.value = [goalTask('parent-task'), goalTask('child-task'), goalTask('other-task')];
    render();
    const parentCard = () => wrapper.find('[data-goal-id="parent"]');
    const childCard = () => parentCard().find('.goal-subgoal-card');
    expect(wrapper.findAll('.goal-task-list')).toHaveLength(0);
    expect(childCard().find('.goal-progress-row').exists()).toBe(true);

    await childCard().find('.goal-tasks-toggle').trigger('click');
    await flushPromises();
    expect(childCard().find('.task-title').text()).toBe('child-task');
    expect(parentCard().find(':scope > .goal-task-list').exists()).toBe(false);
    expect(wrapper.find('[data-goal-id="other"] .goal-task-list').exists()).toBe(false);

    await parentCard().find('.goal-card-head > .goal-tasks-toggle').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.goal-task-list')).toHaveLength(2);
    await parentCard().find('.goal-card-head > .goal-tasks-toggle').trigger('click');
    await flushPromises();
    expect(childCard().find('.task-title').text()).toBe('child-task');
    expect(mocks.updateSettings).toHaveBeenLastCalledWith('sidebar', { expandedGoalTaskListIds: ['child'] });
    wrapper.unmount();
    render();
    expect(parentCard().find('.goal-card-head > .goal-tasks-toggle').attributes('aria-expanded')).toBe('false');
    expect(childCard().find('.goal-tasks-toggle').attributes('aria-expanded')).toBe('true');
  });

  it('omits the task toggle when a goal only has empty tasks', () => {
    mocks.model.goalItems.value = [{ ...manual(), taskMembers: [{ taskId: 'empty' }] }];
    mocks.model.goalTasks.value = [{ ...goalTask('empty'), title: '<span>&nbsp;</span>' }];
    render();
    expect(wrapper.find('.goal-tasks-toggle').exists()).toBe(false);
    expect(wrapper.find('.goal-task-list').exists()).toBe(false);
  });

  it('uses ariaLabel for the manual progress hint without a native tooltip', () => {
    render();

    const progress = wrapper.find('[role="progressbar"]');
    expect(progress.classes()).toContain('ariaLabel');
    expect(progress.attributes('aria-label')).toBe(translate('goalPanel.manualProgressHint'));
    expect(progress.attributes('title')).toBeUndefined();
    expect(wrapper.find('.goal-progress-text').exists()).toBe(false);
  });

  it('renders subgoal icons with the parent icon style and supports custom animated images', () => {
    const animatedChild: GoalListItem = { ...manual(), id: 'animated-child', name: 'Animated child', parentGoalId: 'parent', emoji: '/emojis/custom.gif' };
    const symbolChild: GoalListItem = { ...manual(), id: 'symbol-child', name: 'Symbol child', parentGoalId: 'parent', emoji: '#iconCustom' };
    mocks.model.goalItems.value = [{ ...manual(), id: 'parent', emoji: '#iconParent', subgoals: [animatedChild, symbolChild] }];
    render();

    const icons = wrapper.findAllComponents(EmojiIcon);
    expect(icons).toHaveLength(3);
    expect(icons.map(icon => icon.classes())).toEqual([
      expect.arrayContaining(['goal-card-flag']),
      expect.arrayContaining(['goal-card-flag']),
      expect.arrayContaining(['goal-card-flag'])
    ]);
    expect(icons[0].find('use').attributes('href')).toBe('#iconParent');
    expect(icons[1].find('img').attributes('src')).toBe('/emojis/custom.gif');
    expect(icons[2].find('use').attributes('href')).toBe('#iconCustom');
  });

  it('previews rapid increments immediately and saves every click in order without counting saved entries twice', async () => {
    const writes = [deferred(), deferred(), deferred()];
    let writeIndex = 0;
    mocks.mutate.mockImplementation(async (goalId, mutation) => {
      await writes[writeIndex++].promise;
      publishManualRecord(goalId, mutation.entry);
    });
    render();
    const increment = wrapper.find('.goal-progress-actions .is-primary');
    await increment.trigger('click');
    await increment.trigger('click');
    await increment.trigger('click');
    expect(increment.attributes('disabled')).toBeUndefined();
    expect(wrapper.find('.goal-card-count').text()).toBe('3/10 pages');
    expect(wrapper.find('[role="progressbar"]').attributes('aria-valuenow')).toBe('30');
    expect(wrapper.find('.goal-today-progress').text()).toContain('+3 pages');
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    expect(mocks.model.goalItems.value[0].progressCurrent).toBe(0);

    for (let index = 0; index < writes.length; index++) {
      writes[index].resolve();
      await flushPromises();
      expect(wrapper.find('.goal-card-count').text()).toBe('3/10 pages');
      expect(mocks.mutate).toHaveBeenCalledTimes(Math.min(index + 2, writes.length));
    }
    const entries = mocks.mutate.mock.calls.map(([, mutation]) => mutation.entry);
    expect(new Set(entries.map(entry => entry.id)).size).toBe(3);
    expect(entries.map(entry => entry.value)).toEqual([1, 1, 1]);
    expect(mocks.model.goalItems.value[0].progressCurrent).toBe(3);
  });

  it('accepts a decrement of a queued increment and prevents rapid clicks from going below zero', async () => {
    const firstWrite = deferred();
    mocks.mutate.mockImplementation(async (goalId, mutation) => {
      if (mocks.mutate.mock.calls.length === 1) await firstWrite.promise;
      publishManualRecord(goalId, mutation.entry);
    });
    render();
    await wrapper.find('.goal-progress-actions .is-primary').trigger('click');
    const decrement = wrapper.find('.goal-progress-actions button');
    expect(decrement.attributes('disabled')).toBeUndefined();
    await decrement.trigger('click');
    expect(wrapper.find('.goal-card-count').text()).toBe('0/10 pages');
    expect(decrement.attributes('disabled')).toBeDefined();
    await decrement.trigger('click');
    firstWrite.resolve();
    await flushPromises();
    expect(mocks.mutate.mock.calls.map(([, mutation]) => mutation.entry.value)).toEqual([1, -1]);
    expect(mocks.model.goalItems.value[0].progressCurrent).toBe(0);
  });

  it('finishes queued clicks when reaching the target moves a goal to the completed category', async () => {
    const firstWrite = deferred();
    mocks.model.goalItems.value = [{ ...manual(), progressCurrent: 9, progressPercent: 90 }];
    mocks.mutate.mockImplementation(async (goalId, mutation) => {
      if (mocks.mutate.mock.calls.length === 1) await firstWrite.promise;
      publishManualRecord(goalId, mutation.entry);
    });
    render();
    const increment = wrapper.find('.goal-progress-actions .is-primary');
    await increment.trigger('click');
    await increment.trigger('click');
    await increment.trigger('click');
    expect(wrapper.find('.goal-card-count').text()).toBe('12/10 pages');
    expect(wrapper.findAll('.goal-status-tabs button')[0].attributes('aria-pressed')).toBe('true');
    firstWrite.resolve();
    await flushPromises();
    expect(mocks.mutate).toHaveBeenCalledTimes(3);
    expect(mocks.model.goalItems.value[0].progressCurrent).toBe(12);
    expect(wrapper.find('.goal-card-count').text()).toBe('12/10 pages');
    expect(wrapper.findAll('.goal-status-tabs button')[1].attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('[role="progressbar"]').attributes('aria-valuenow')).toBe('100');
  });

  it('queues rapid adjustments to different goals and subgoals independently', async () => {
    const firstWrite = deferred();
    const child = { ...manual(), id: 'child', parentGoalId: 'parent' };
    mocks.model.goalItems.value = [manual(), { ...manual(), id: 'parent', derivedFromSubgoals: true, subgoals: [child] }];
    mocks.mutate.mockImplementation(async (goalId, mutation) => {
      if (mocks.mutate.mock.calls.length === 1) await firstWrite.promise;
      publishManualRecord(goalId, mutation.entry);
    });
    render();
    await wrapper.find('[data-goal-id="g"] .is-primary').trigger('click');
    await wrapper.find('.goal-subgoal-card .is-primary').trigger('click');
    await wrapper.find('.goal-subgoal-card .is-primary').trigger('click');
    expect(wrapper.find('[data-goal-id="g"] .goal-card-count').text()).toBe('1/10 pages');
    expect(wrapper.find('.goal-subgoal-card .goal-card-count').text()).toBe('2/10 pages');
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    firstWrite.resolve();
    await flushPromises();
    expect(mocks.mutate.mock.calls.map(([goalId]) => goalId)).toEqual(['g', 'child', 'child']);
    expect(mocks.model.goalItems.value[0].progressCurrent).toBe(1);
    expect(mocks.model.goalItems.value[1].subgoals[0].progressCurrent).toBe(2);
  });

  it('retains the remaining clicks after a failed write and resumes them after retrying the same entry', async () => {
    const firstWrite = deferred();
    mocks.mutate.mockImplementation(async (goalId, mutation) => {
      if (mocks.mutate.mock.calls.length === 1) await firstWrite.promise;
      publishManualRecord(goalId, mutation.entry);
    });
    render();
    const increment = wrapper.find('.goal-progress-actions .is-primary');
    await increment.trigger('click');
    await increment.trigger('click');
    await increment.trigger('click');
    firstWrite.reject(new Error('offline'));
    await flushPromises();
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    expect(wrapper.find('.goal-card-count').text()).toBe('3/10 pages');
    expect(increment.attributes('disabled')).toBeDefined();
    const failedEntry = mocks.mutate.mock.calls[0][1].entry;
    await button('goalPanel.retry').trigger('click');
    await flushPromises();
    expect(mocks.mutate).toHaveBeenCalledTimes(4);
    expect(mocks.mutate.mock.calls[1][1].entry).toEqual(failedEntry);
    expect(mocks.model.goalItems.value[0].progressCurrent).toBe(3);
    expect(increment.attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });

  it('retries a failed refresh without repeating a saved increment, then continues queued clicks', async () => {
    const firstRefresh = deferred();
    mocks.mutate.mockImplementation(async (goalId, mutation) => publishManualRecord(goalId, mutation.entry));
    mocks.model.refreshGoalProgress.mockImplementationOnce(() => firstRefresh.promise);
    render();
    const increment = wrapper.find('.goal-progress-actions .is-primary');
    await increment.trigger('click');
    await increment.trigger('click');
    expect(wrapper.find('.goal-card-count').text()).toBe('2/10 pages');
    firstRefresh.reject(new Error('refresh failed'));
    await flushPromises();
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    await button('goalPanel.retry').trigger('click');
    await flushPromises();
    expect(mocks.mutate).toHaveBeenCalledTimes(2);
    expect(mocks.model.goalItems.value[0].progressCurrent).toBe(2);
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });

  it('discards unsaved queued clicks when cancelling a failed adjustment', async () => {
    const firstWrite = deferred();
    mocks.mutate.mockImplementationOnce(() => firstWrite.promise);
    render();
    const increment = wrapper.find('.goal-progress-actions .is-primary');
    await increment.trigger('click');
    await increment.trigger('click');
    firstWrite.reject(new Error('offline'));
    await flushPromises();
    await wrapper.find('.goal-feedback button:last-child').trigger('click');
    await flushPromises();
    expect(wrapper.find('.goal-card-count').text()).toBe('0/10 pages');
    expect(increment.attributes('disabled')).toBeUndefined();
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    await increment.trigger('click');
    await flushPromises();
    expect(mocks.mutate).toHaveBeenCalledTimes(2);
  });

  it('keeps completed tasks after unfinished tasks and updates the shared checkbox when toggled', async () => {
    const tasks: Task[] = [
      { ...goalTask('done-first'), status: 'completed' },
      goalTask('pending'),
      { ...goalTask('empty'), title: '<span>&nbsp;</span>' },
      { ...goalTask('working'), status: 'in-progress' },
      { ...goalTask('done-second'), status: 'completed' }
    ];
    mocks.model.goalItems.value = [{ ...manual(), taskMembers: tasks.map(task => ({ taskId: task.id })) }];
    mocks.model.goalTasks.value = tasks;
    mocks.settings.sidebar.expandedGoalTaskListIds = ['g'];
    render();
    const cards = () => wrapper.findAll('.goal-task-list .task-card');
    const titles = () => cards().map(card => card.find('.task-title-wrap .task-title').text());
    expect(titles()).toEqual(['pending', 'working', 'done-first', 'done-second']);
    expect(cards().map(card => card.find('.task-card-header .task-checkbox').classes().includes('checked'))).toEqual([false, false, true, true]);
    expect(cards()[1].find('.task-checkbox').classes()).toContain('status-in-progress');
    expect(cards()[2].classes()).toContain('task-completed');

    await cards()[0].find('.task-checkbox-wrapper').trigger('click');
    await flushPromises();
    expect(mocks.updateTaskMarkdown).toHaveBeenCalledWith('block-pending', true, true, undefined, 'completed');
    expect(titles()).toEqual(['working', 'done-first', 'pending', 'done-second']);
    expect(cards()[2].find('.task-checkbox').classes()).toContain('checked');

    await cards()[1].find('.task-checkbox-wrapper').trigger('click');
    await flushPromises();
    expect(mocks.updateTaskMarkdown).toHaveBeenLastCalledWith('block-done-first', false, true, undefined, 'pending');
    expect(titles()).toEqual(['done-first', 'working', 'pending', 'done-second']);
    expect(cards()[0].find('.task-checkbox').classes()).not.toContain('checked');
  });

  it('renders each subgoal’s own task cards with sorting, checkboxes and task interactions', async () => {
    const parentTask = goalTask('parent-task');
    const pendingTask = goalTask('child-pending');
    const completedTask: Task = { ...goalTask('child-completed'), status: 'completed' };
    const emptyTask: Task = { ...goalTask('child-empty'), title: '<span>&nbsp;</span>' };
    const child: GoalListItem = {
      ...manual(), id: 'child', name: 'Child goal', parentGoalId: 'parent',
      taskMembers: [pendingTask, completedTask, emptyTask].map(task => ({ taskId: task.id }))
    };
    mocks.model.goalItems.value = [{
      ...manual(), id: 'parent', derivedFromSubgoals: true,
      taskMembers: [{ taskId: parentTask.id }],
      subgoals: [child, { ...manual(), id: 'empty-child', parentGoalId: 'parent' }]
    }];
    mocks.model.goalTasks.value = [completedTask, parentTask, emptyTask, pendingTask];
    mocks.settings.sidebar.expandedGoalTaskListIds = ['parent', 'child'];
    render();
    const parentCards = wrapper.findAll('.goal-card > .goal-task-list > .task-card');
    const parentCard = wrapper.find('.goal-card[data-goal-id="parent"]').element;
    const parentSectionOrder = Array.from(parentCard.children).map(element => element.className);
    expect(parentSectionOrder.indexOf('goal-subgoal-list')).toBeLessThan(parentSectionOrder.indexOf('goal-task-list'));
    expect(parentCards).toHaveLength(1);
    expect(parentCards[0].find('.task-title-wrap .task-title').text()).toBe('parent-task');
    const subgoalCards = wrapper.findAll('.goal-subgoal-card');
    const taskCards = subgoalCards[0].findAll('.goal-task-list .task-card');
    expect(taskCards.map(card => card.find('.task-title-wrap .task-title').text())).toEqual(['child-pending', 'child-completed']);
    expect(taskCards[1].find('.task-checkbox').classes()).toContain('checked');
    expect(taskCards[0].find('.task-goal-badge').text()).toContain('Child goal');
    expect(subgoalCards[1].find('.goal-task-list').exists()).toBe(false);

    await taskCards[0].find('.task-card-expand-btn').trigger('click');
    expect(taskCards[0].find('.subtask-title').text()).toBe('Child child-pending');
    await taskCards[0].find('.task-title-wrap').trigger('click');
    expect(mocks.openBlock).toHaveBeenCalledWith('block-child-pending');
    await taskCards[0].find('.task-card-header .task-checkbox-wrapper').trigger('click');
    await flushPromises();
    expect(mocks.updateTaskMarkdown).toHaveBeenCalledWith('block-child-pending', true, true, undefined, 'completed');
    expect(taskCards[0].find('.task-card-header .task-checkbox').classes()).toContain('checked');
    expect(parentTask.status).toBe('pending');
    expect(parentCards[0].find('.task-subtasks').exists()).toBe(false);
  });

  it('expands each task independently and keeps its children expanded after a task refresh', async () => {
    mocks.model.goalItems.value = [{ ...manual(), taskMembers: [{ taskId: 'first' }, { taskId: 'second' }] }];
    mocks.model.goalTasks.value = [goalTask('first'), goalTask('second')];
    mocks.settings.sidebar.expandedGoalTaskListIds = ['g'];
    render();
    const cards = wrapper.findAll('.goal-task-list .task-card');
    expect(cards.every(card => !card.find('.task-subtasks').exists())).toBe(true);
    await cards[0].find('.task-card-expand-btn').trigger('click');
    expect(cards[0].find('.subtask-title').text()).toBe('Child first');
    expect(cards[0].find('.task-card-expand-btn').classes()).toContain('expanded');
    expect(cards[1].find('.task-subtasks').exists()).toBe(false);

    mocks.model.goalTasks.value = [goalTask('first'), goalTask('second')];
    await flushPromises();
    expect(cards[0].find('.task-subtasks').exists()).toBe(true);
    await cards[1].find('.task-card-expand-btn').trigger('click');
    await cards[0].find('.task-card-expand-btn').trigger('click');
    expect(cards[0].find('.task-subtasks').exists()).toBe(false);
    expect(cards[1].find('.subtask-title').text()).toBe('Child second');
    expect(mocks.openBlock).not.toHaveBeenCalled();
  });

  it('opens and completes a nested subtask using its own block', async () => {
    const task = goalTask('parent');
    task.subtasks![0].subtasks = [{ id: 'nested', nodeId: 'block-nested', title: 'Nested child', completed: false }];
    mocks.model.goalItems.value = [{ ...manual(), taskMembers: [{ taskId: task.id }] }];
    mocks.model.goalTasks.value = [task];
    mocks.settings.sidebar.expandedGoalTaskListIds = ['g'];
    render();
    await wrapper.find('.task-card-expand-btn').trigger('click');
    const nested = wrapper.find('[data-subtask-id="nested"]');
    await nested.find('.subtask-title').trigger('click');
    expect(mocks.openBlock).toHaveBeenCalledWith('block-nested');
    await nested.find('.task-checkbox-wrapper').trigger('click');
    await flushPromises();
    expect(mocks.updateTaskMarkdown).toHaveBeenCalledWith('block-nested', true, true, undefined, 'completed');
    expect(task.subtasks![0].subtasks![0].completed).toBe(true);
    expect(task.subtasks![0].completed).toBe(false);
    expect(mocks.model.loadGoalsData).toHaveBeenCalledWith({ taskUseCache: false });
    expect(wrapper.find('.task-card-expand-btn').classes()).toContain('expanded');
  });

  it('opens a linked habit instead of offering manual edits or task navigation', async () => {
    mocks.model.goalItems.value = [{ ...manual(), progressMode: 'habit', habitId: 'h', habitProgressMetric: 'days', progressCurrent: 1, progressTarget: 8 }];
    const requested = vi.fn();
    const unsubscribe = eventBus.on(Events.HABIT_TRACKER_PANEL_OPEN_REQUEST, requested);
    render();
    expect(wrapper.find('.goal-card-count').text()).toContain('1/8');
    expect(wrapper.find('.goal-progress-actions').exists()).toBe(false);
    await wrapper.find('.goal-title-button').trigger('click');
    expect(requested).toHaveBeenCalledWith({ target: 'habit-detail', habitId: 'h' });
    expect(wrapper.find('.goal-record-dialog').exists()).toBe(false);
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(mocks.openTask).not.toHaveBeenCalled();
    unsubscribe();
  });
  it('keeps the card available after a failed unit increment and retries the same entry', async () => {
    mocks.mutate.mockRejectedValueOnce(new Error('offline'));
    render();
    expect(wrapper.find('.goal-progress-row .goal-progress-actions').exists()).toBe(true);
    expect(wrapper.find('.goal-progress-actions input').exists()).toBe(false);
    await wrapper.find('.goal-progress-actions .is-primary').trigger('click');
    await flushPromises();
    expect(wrapper.find('.goal-card').exists()).toBe(true);
    const first = mocks.mutate.mock.calls[0][1].entry;
    expect(first).toMatchObject({ value: 1, date: goalDateKey() });
    expect(wrapper.find('.goal-progress-actions .is-primary').attributes('disabled')).toBeDefined();
    await button('goalPanel.retry').trigger('click');
    await flushPromises();
    expect(mocks.mutate.mock.calls[1][1].entry).toEqual(first);
    expect(wrapper.find('.goal-progress-actions .is-primary').attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(mocks.openTask).not.toHaveBeenCalled();
  });

  it('decreases progress by one while preserving an older record worth five units', async () => {
    const goal = manual();
    goal.progressCurrent = 6;
    goal.progressEntries = [
      { id: 'first', value: 1, date: goalDateKey(), createdAt: '2026-10-01T00:00:00Z' },
      { id: 'last', value: 5, date: '2020-01-01', createdAt: '2026-10-02T00:00:00Z' }
    ];
    mocks.model.goalItems.value = [goal];
    render();
    await wrapper.find('.goal-progress-actions button').trigger('click');
    await flushPromises();
    expect(mocks.mutate).toHaveBeenCalledWith('g', { type: 'record', entry: expect.objectContaining({ value: -1, date: goalDateKey() }) });
    expect(goal.progressEntries.map(entry => entry.value)).toEqual([1, 5]);
  });

  it.each([0, 0.5])('disables decrement at %s so a unit adjustment cannot make progress negative', async current => {
    mocks.model.goalItems.value = [{ ...manual(), progressCurrent: current }];
    render();
    const decrement = wrapper.find('.goal-progress-actions button');
    expect(decrement.attributes('disabled')).toBeDefined();
    await decrement.trigger('click');
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(wrapper.find('.goal-progress-actions .is-primary').attributes('disabled')).toBeUndefined();
  });

  it('adjusts a manual child by one and blocks both buttons when its parent is paused', async () => {
    const child = { ...manual(), id: 'child', parentGoalId: 'parent', progressCurrent: 3 };
    const parent = { ...manual(), id: 'parent', derivedFromSubgoals: true, subgoals: [child] };
    mocks.model.goalItems.value = [parent];
    render();
    expect(wrapper.findAll('.goal-progress-actions')).toHaveLength(1);
    expect(wrapper.find('.goal-subgoal-card .goal-progress-row .goal-progress-actions').exists()).toBe(true);
    await wrapper.find('.goal-subgoal-card .is-primary').trigger('click');
    await flushPromises();
    expect(mocks.mutate).toHaveBeenCalledWith('child', { type: 'record', entry: expect.objectContaining({ value: 1 }) });
    mocks.model.goalItems.value = [{ ...parent, paused: true }];
    await wrapper.findAll('.goal-status-tabs button')[2].trigger('click');
    expect(wrapper.findAll('.goal-progress-actions button').every(button => button.attributes('disabled') !== undefined)).toBe(true);
  });

  it('starts direct goal focus without tasks and converts a backfill in hours to minutes', async () => {
    mocks.model.goalItems.value = [{ ...manual(), progressMode: 'focus', progressUnit: 'hours', progressTarget: 2, progressCurrent: 0.5, progressPercent: 25 }];
    const requested = vi.fn();
    const unsubscribe = eventBus.on(Events.FOCUS_TIMER_PANEL_OPEN_REQUEST, requested);
    render();
    expect(wrapper.find('.goal-card-count').text()).toContain('0.5/2');
    await button('goalPanel.startFocus').trigger('click');
    expect(requested).toHaveBeenCalledWith(expect.objectContaining({ target: expect.objectContaining({ type: 'goal', id: 'g' }) }));
    unsubscribe();
    await wrapper.find('.goal-title-button').trigger('click');
    await wrapper.find('.goal-record-dialog input[type="number"]').setValue('1.5');
    await wrapper.find('.goal-record-dialog input[type="date"]').setValue('2020-01-01');
    await wrapper.find('textarea').setValue('Reading');
    await wrapper.find('.goal-record-dialog form').trigger('submit');
    await flushPromises();
    expect(mocks.addFocus).toHaveBeenCalledWith(90, expect.objectContaining({ type: 'goal', id: 'g' }), expect.objectContaining({ date: '2020-01-01', note: 'Reading' }));
  });

  it('shows an empty category and selects the completed category after reaching the target', async () => {
    mocks.model.goalItems.value = [{ ...manual(), progressCurrent: 9, progressPercent: 90 }];
    render();
    await wrapper.findAll('.goal-status-tabs button')[1].trigger('click');
    expect(wrapper.find('.goal-empty').text()).toBe(translate('goalPanel.emptyFiltered'));
    await wrapper.findAll('.goal-status-tabs button')[0].trigger('click');
    mocks.model.refreshGoalProgress.mockImplementation(async () => {
      mocks.model.goalItems.value = [{ ...manual(), progressCurrent: 10, status: 'completed', progressPercent: 100 }];
    });
    await wrapper.find('.goal-progress-actions .is-primary').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.goal-status-tabs button')[1].attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('[role="progressbar"]').attributes('aria-valuenow')).toBe('100');
  });

  it('reopens a completed goal after a unit decrement and disables both adjustments while paused', async () => {
    mocks.model.goalItems.value = [{ ...manual(), progressCurrent: 10, status: 'completed', progressPercent: 100, progressEntries: [{ id: 'latest', value: 10, date: goalDateKey(), createdAt: new Date().toISOString() }] }];
    mocks.mutate.mockImplementation(async (_id, mutation) => {
      const goal = mocks.model.goalItems.value[0];
      mocks.model.goalItems.value = [mutation.type === 'record'
        ? { ...goal, progressCurrent: 9, status: 'in-progress', progressPercent: 90, progressEntries: [...goal.progressEntries, mutation.entry] }
        : { ...goal, paused: mutation.paused }];
    });
    render();
    await wrapper.findAll('.goal-status-tabs button')[1].trigger('click');
    await wrapper.find('.goal-progress-actions button').trigger('click');
    await flushPromises();
    expect(wrapper.find('.goal-card-count').text()).toContain('9/10');
    expect(wrapper.findAll('.goal-status-tabs button')[0].attributes('aria-pressed')).toBe('true');
    await button('goalPanel.pause').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.goal-status-tabs button')[2].attributes('aria-pressed')).toBe('true');
    expect(wrapper.findAll('.goal-progress-actions button').every(button => button.attributes('disabled') !== undefined)).toBe(true);
    await button('goalPanel.resume').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.goal-progress-actions button').every(button => button.attributes('disabled') === undefined)).toBe(true);
    expect(wrapper.findAll('.goal-status-tabs button')[0].attributes('aria-pressed')).toBe('true');
  });

  it('keeps all history, submits edits with date and note, and prevents keyboard bubbling to task navigation', async () => {
    const goal = manual();
    goal.progressEntries = Array.from({ length: 12 }, (_, i) => ({ id: `r-${i}`, value: i + 1, date: '2020-01-01', createdAt: `2020-01-01T00:${String(i).padStart(2, '0')}:00Z`, note: `Note ${i}` }));
    mocks.model.goalItems.value = [goal];
    render();
    await wrapper.find('.goal-title-button').trigger('click');
    expect(wrapper.findAll('.goal-record-history li')).toHaveLength(12);
    await wrapper.find('.goal-record-history button').trigger('click');
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('Note 11');
    await wrapper.find('.goal-record-dialog input[type="number"]').setValue('4.5');
    await wrapper.find('.goal-record-dialog input[type="date"]').setValue('2020-01-02');
    await wrapper.find('textarea').setValue('Revised');
    await wrapper.find('.goal-record-dialog input').trigger('keydown', { key: 'Enter' });
    await wrapper.find('.goal-record-dialog form').trigger('submit');
    await flushPromises();
    expect(mocks.mutate).toHaveBeenCalledWith('g', { type: 'edit', entry: expect.objectContaining({ id: 'r-11', value: 4.5, date: '2020-01-02', note: 'Revised' }) });
    expect(mocks.openTask).not.toHaveBeenCalled();
  });

  it('retains a dialog draft through failed save and rejects future dates', async () => {
    render();
    await wrapper.find('.goal-title-button').trigger('click');
    await wrapper.find('.goal-record-dialog input[type="number"]').setValue('3');
    await wrapper.find('textarea').setValue('Draft');
    await wrapper.find('.goal-record-dialog input[type="date"]').setValue('2099-01-01');
    await wrapper.find('.goal-record-dialog form').trigger('submit');
    expect(mocks.mutate).not.toHaveBeenCalled();
    await wrapper.find('.goal-record-dialog input[type="date"]').setValue('2020-01-01');
    mocks.mutate.mockRejectedValueOnce(new Error('offline'));
    await wrapper.find('.goal-record-dialog form').trigger('submit');
    await flushPromises();
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('Draft');
    const stable = mocks.mutate.mock.calls[0][1].entry.id;
    await wrapper.find('.goal-record-error button').trigger('click');
    await flushPromises();
    expect(mocks.mutate.mock.calls[1][1].entry.id).toBe(stable);
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('');
  });
});
