import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import type { Task } from '@/api';

vi.mock('@/main', () => ({
  usePlugin: () => ({ loadData: vi.fn().mockResolvedValue(null), saveData: vi.fn() }),
  openHabitTrackerFocusTimer: vi.fn()
}));
vi.mock('@/composables/useGoals', () => ({ useGoals: () => ({
  goalDefinitions: ref([]), goalDocuments: ref([]), goalTasks: ref([]), goalItems: ref([]),
  goalsLoading: ref(false), loadGoalsData: vi.fn(), refreshGoalDocuments: vi.fn(),
  saveGoalDefinition: vi.fn(), saveGoalDefinitions: vi.fn(), saveTaskGoalMembership: vi.fn()
}) }));
vi.mock('@/kernelBridge', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(), refreshKernelTaskIndex: vi.fn()
}));
vi.mock('@/composables/useCheckinNotes', () => ({
  useCheckinNotes: () => ({ ensureDatesLoaded: vi.fn().mockResolvedValue(undefined),
    hydrateTimelineTarget: (target: object) => target, updateNote: vi.fn() })
}));

const { TaskRepository } = await import('@/api');
const { resetCrdtRepository } = await import('@/crdtStore');
const { useUserSettings } = await import('@/composables/useUserSettings');
const { default: TaskScopeDialog } = await import('../TaskScopeDialog.vue');
const { default: TaskManager } = await import('../TaskManager.vue');
const { default: KanbanView } = await import('../KanbanView.vue');
const { default: SySwitch } = await import('../SiyuanTheme/SySwitch.vue');
const { DEFAULT_SETTINGS } = await import('@/utils/userSettings');

const notebooks = [{ id: 'nb', name: 'Notebook' }, { id: 'other', name: 'Other notebook' }];
const notebookTask: Task = {
  id: 'task', blockId: 'task', rootId: 'doc', notebookId: 'nb', type: 'block', title: 'Task',
  status: 'pending', priority: 'none', tags: [], createdAt: '2026-10-01', updatedAt: '2026-10-01'
};

describe('notebook visibility in sources', () => {
  const wrappers: VueWrapper[] = [];

  beforeEach(async () => {
    resetCrdtRepository();
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
    const { data, loadSettings } = useUserSettings();
    await loadSettings();
    Object.assign(data.taskManager, structuredClone(DEFAULT_SETTINGS.taskManager), { scopeInitialized: true });
    Object.assign(data.kanban, structuredClone(DEFAULT_SETTINGS.kanban));
    vi.spyOn(TaskRepository, 'getAllTasks').mockResolvedValue([notebookTask]);
    vi.spyOn(TaskRepository, 'getCachedTasksOnly').mockResolvedValue([]);
    vi.spyOn(TaskRepository, 'getKernelMaterializedTasks').mockResolvedValue({ tasks: [] } as never);
    vi.spyOn(TaskRepository, 'getTasksByBlockIds').mockResolvedValue(new Map());
    vi.spyOn(TaskRepository, 'clearCache').mockResolvedValue(undefined);
    vi.spyOn(TaskRepository, 'getBlockTasks').mockResolvedValue([notebookTask]);
  });

  afterEach(() => {
    wrappers.splice(0).forEach(wrapper => wrapper.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetCrdtRepository();
  });

  it('saves visibility independently of collection and retains hidden closed notebooks', async () => {
    const wrapper = shallowMount(TaskScopeDialog, {
      props: { show: true, initialTab: 'scope', showScopeTab: true, notebooks, excludedNotebookIds: [], hiddenNotebookIds: ['closed'] },
      global: { stubs: { SySwitch: false } }
    });
    wrappers.push(wrapper);
    await flushPromises();
    const eye = wrapper.find('.task-scope-notebook-visibility');
    await eye.trigger('click');
    expect(eye.attributes('aria-pressed')).toBe('true');
    expect(eye.find('icon-stub').attributes('name')).toBe('eyeOff');
    expect(wrapper.find('.task-scope-item input').element).toHaveProperty('checked', true);
    await wrapper.find('.task-scope-header .icon-button').trigger('click');
    const payload = wrapper.emitted('save')!.at(-1)![0] as any;
    expect(payload).toMatchObject({ hiddenNotebookIds: ['closed', 'nb'], excludedNotebookIds: [] });

    await wrapper.setProps({ show: false });
    await wrapper.setProps({ show: true, hiddenNotebookIds: payload.hiddenNotebookIds });
    await flushPromises();
    expect(wrapper.find('.task-scope-notebook-visibility').attributes('aria-pressed')).toBe('true');
    await wrapper.findComponent(SySwitch).find('input').setValue(false);
    await wrapper.find('.task-scope-header .icon-button').trigger('click');
    expect(wrapper.emitted('save')!.at(-1)![0]).toMatchObject({ hiddenNotebookIds: ['closed', 'nb'], excludedNotebookIds: ['nb'] });
    await wrapper.find('.task-scope-notebook-visibility').trigger('click');
    await wrapper.find('.task-scope-header .icon-button').trigger('click');
    expect(wrapper.emitted('save')!.at(-1)![0]).toMatchObject({ hiddenNotebookIds: ['closed'], excludedNotebookIds: ['nb'] });
  });

  it('updates both source menus while continuing to load hidden notebook tasks', async () => {
    const dock = shallowMount(TaskManager);
    const view = shallowMount(KanbanView);
    wrappers.push(dock, view);
    await flushPromises();
    const dockState = (dock.vm.$ as any).setupState;
    const viewState = (view.vm.$ as any).setupState;
    dockState.notebooks = notebooks;
    viewState.notebooks = notebooks;
    await flushPromises();
    expect(dockState.notebookOptions.map((option: any) => option.value)).toContain('notebook:nb');
    expect(viewState.sourceOptions.map((option: any) => option.value)).toContain('notebook:nb');

    await useUserSettings().updateSettings('taskManager', { hiddenNotebookIds: ['nb'] });
    await flushPromises();
    for (const state of [dockState, viewState]) {
      expect(state.enabledNotebooks.map((notebook: any) => notebook.id)).toContain('nb');
      expect(state.excludedNotebookIds).toEqual([]);
    }
    expect(dockState.notebookOptions.map((option: any) => option.value)).toEqual(['all', 'notebook:other']);
    expect(viewState.sourceOptions.map((option: any) => option.value)).toEqual(['all', 'notebook:other']);
    expect(TaskRepository.isNotebookExcluded('nb')).toBe(false);
    await viewState.loadTasks(true, { silent: true, validateSelection: false });
    expect(viewState.tasks.map((task: Task) => task.id)).toContain('task');

    await useUserSettings().updateSettings('taskManager', { hiddenNotebookIds: [] });
    await flushPromises();
    expect(dockState.notebookOptions.map((option: any) => option.value)).toContain('notebook:nb');
    expect(viewState.sourceOptions.map((option: any) => option.value)).toContain('notebook:nb');
  });

  it('resets hidden notebook selections across all views, including restored selections', async () => {
    const dock = shallowMount(TaskManager);
    const view = shallowMount(KanbanView);
    wrappers.push(dock, view);
    await flushPromises();
    const dockState = (dock.vm.$ as any).setupState;
    const viewState = (view.vm.$ as any).setupState;
    dockState.filterNotebook = 'notebook:nb';
    for (const prefix of ['kanban', 'list', 'table', 'gantt', 'calendar']) {
      viewState[`${prefix}FilterType`] = 'notebook:nb';
    }
    await flushPromises();
    await useUserSettings().updateSettings('taskManager', { hiddenNotebookIds: ['nb'] });
    await flushPromises();
    expect(dockState.filterNotebook).toBe('all');
    for (const prefix of ['kanban', 'list', 'table', 'gantt', 'calendar']) {
      expect(viewState[`${prefix}FilterType`]).toBe('all');
    }
    dockState.filterNotebook = 'notebook:nb';
    viewState.ganttFilterType = 'notebook:nb';
    await flushPromises();
    expect(dockState.filterNotebook).toBe('all');
    expect(viewState.ganttFilterType).toBe('all');
  });
});
