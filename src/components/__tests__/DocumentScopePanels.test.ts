import {
  flushPromises,
  mount,
} from '@vue/test-utils'
import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { getHabits, listDocsByPath } from '@/api'
import { invalidateFiletreeDocumentTree } from '@/utils/filetreeDocumentTree'
import DocumentGroupManagerPanel from '../DocumentGroupManagerPanel.vue'
import GoalManagerPanel from '../GoalManagerPanel.vue'

vi.mock('@/api', () => ({
  getHabits: vi.fn().mockResolvedValue([]),
  listDocsByPath: vi.fn().mockResolvedValue({ files: [] }),
}))

const document = {
  id: 'document-1',
  name: 'Instant document',
  notebookId: 'notebook-1',
  notebookName: 'Notebook',
  path: '/Instant document',
  storagePath: '/document-1.sy',
}

const documentGroup = {
  id: 'group-1',
  name: 'Group',
  members: [],
  order: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const goal = {
  id: 'goal-1',
  name: 'Goal',
  members: [],
  taskMembers: [],
  excludedTaskMembers: [],
  order: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const panelStubs = {
  EmojiIcon: true,
  Icon: true,
  SyButton: { template: '<button type="button"><slot /></button>' },
  SyInput: { template: '<input />' },
  TaskDatePopover: true,
}

describe('document scope management panels', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    invalidateFiletreeDocumentTree()
    vi.mocked(listDocsByPath).mockResolvedValue({ files: [] })
  })

  it.each(['stacked', 'split'] as const)('nests subgoal cards and edits their own scope in the %s layout', async (layout) => {
    const parent = { ...goal, id: 'parent' }
    const child = { ...goal, id: 'child', parentGoalId: parent.id, progressMode: 'manual' as const, progressTarget: 10 }
    const task = {
      id: 'task-1', type: 'block', title: 'Task', status: 'pending',
      notebookId: document.notebookId, rootId: document.id, hPath: document.path,
    } as any
    const wrapper = mount(GoalManagerPanel, {
      attachTo: globalThis.document.body,
      props: { layout, goals: [parent, { ...goal, id: 'other' }, child], documents: [document], allDocuments: [document], tasks: [task] },
      global: { stubs: panelStubs },
    })
    try {
      await flushPromises()
      expect(wrapper.findAll('.goal-list > .goal-item').map(card => card.attributes('data-goal-id'))).toEqual(['parent', 'other'])
      const parentCard = wrapper.find('[data-goal-id="parent"]')
      const childCard = parentCard.find('.goal-subgoal-list > [data-goal-id="child"]')
      expect(childCard.exists()).toBe(true)
      await childCard.find('.goal-item-content').trigger('click')
      expect(childCard.classes()).toContain('active')
      expect(parentCard.classes()).not.toContain('active')
      expect(parentCard.find('.goal-panel-toggle').attributes('aria-expanded')).toBe('false')
      expect(childCard.find('.goal-panel-toggle').attributes('aria-expanded')).toBe('true')

      const scopePanel = layout === 'split'
        ? wrapper.find('.goal-document-panel-host .goal-document-panel')
        : childCard.find('.goal-document-panel')
      expect(scopePanel.exists()).toBe(true)
      await scopePanel.find('.goal-tree-document-item .goal-checkbox-input').setValue(true)
      await childCard.find('.goal-progress-setting input[type="number"]').setValue('20')
      const saved = wrapper.emitted('update:goals')!.at(-1)![0] as any[]
      expect(saved.find(item => item.id === 'child')).toMatchObject({
        parentGoalId: 'parent', progressTarget: 20,
        members: [{ documentId: document.id, notebookId: document.notebookId }],
      })
      expect(saved.find(item => item.id === 'parent').members).toEqual([])
      expect(childCard.find('.goal-panel-toggle').attributes('aria-expanded')).toBe('true')
    } finally {
      wrapper.unmount()
    }
  })

  it('places newly added subgoals inside their parent card', async () => {
    const wrapper = mount(GoalManagerPanel, {
      props: { goals: [goal], documents: [], allDocuments: [] },
      global: { stubs: panelStubs },
    })
    try {
      await flushPromises()
      await wrapper.find('.goal-add-subgoal').trigger('click')
      expect(wrapper.findAll('.goal-list > .goal-item')).toHaveLength(1)
      const childCard = wrapper.find('[data-goal-id="goal-1"] > .goal-subgoal-list > .goal-item')
      expect(childCard.exists()).toBe(true)
      expect(childCard.classes()).toContain('active')
      const saved = wrapper.emitted('update:goals')!.at(-1)![0] as any[]
      expect(saved.find(item => item.id === childCard.attributes('data-goal-id'))).toMatchObject({ parentGoalId: goal.id })
    } finally {
      wrapper.unmount()
    }
  })

  it.each(['stacked', 'split'] as const)('activates goal cards from padding, labels and setting gaps in the %s layout', async (layout) => {
    const wrapper = mount(GoalManagerPanel, {
      attachTo: globalThis.document.body,
      props: {
        layout,
        goals: [
          { ...goal, id: 'parent' },
          { ...goal, id: 'child', parentGoalId: 'parent', progressMode: 'manual', progressTarget: 10 },
          { ...goal, id: 'other' },
        ],
        documents: [document], allDocuments: [document],
        tasks: [{
          id: 'task-1', type: 'block', title: 'Task', status: 'pending',
          notebookId: document.notebookId, rootId: document.id, hPath: document.path,
        } as any],
      },
      global: { stubs: panelStubs },
    })
    try {
      await flushPromises()
      const parentCard = wrapper.find('[data-goal-id="parent"]')
      const childCard = wrapper.find('[data-goal-id="child"]')
      const otherCard = wrapper.find('[data-goal-id="other"]')
      for (const selector of [
        '.goal-item-content', '.goal-item-details', '.goal-item-main', '.goal-count',
        '.goal-item-footer', '.goal-due-date-label', '.goal-progress-settings',
        '.goal-progress-setting > span', '.goal-progress-quantity-row',
      ]) {
        await otherCard.trigger('click')
        expect(otherCard.classes()).toContain('active')
        await childCard.find(selector).trigger('click')
        expect(childCard.classes()).toContain('active')
        expect(parentCard.classes()).not.toContain('active')
        expect(otherCard.classes()).not.toContain('active')
        expect(childCard.attributes('aria-pressed')).toBe('true')
        expect(childCard.find('.goal-panel-toggle').attributes('aria-expanded')).toBe('true')
      }

      // Repeated background clicks keep the task settings open.
      await childCard.trigger('click')
      expect(childCard.find('.goal-panel-toggle').attributes('aria-expanded')).toBe('true')
      const scopePanel = layout === 'split'
        ? wrapper.find('.goal-document-panel-host .goal-document-panel')
        : childCard.find('.goal-document-panel')
      expect(scopePanel.exists()).toBe(true)
      await scopePanel.find('.goal-tree-document-item .goal-checkbox-input').setValue(true)
      const saved = wrapper.emitted('update:goals')!.at(-1)![0] as any[]
      expect(saved.find(item => item.id === 'child').members).toMatchObject([
        { documentId: document.id, notebookId: document.notebookId },
      ])
      expect(saved.find(item => item.id === 'parent').members).toEqual([])

      await parentCard.find('.goal-subgoal-list').trigger('click')
      expect(parentCard.classes()).toContain('active')
      expect(childCard.classes()).not.toContain('active')
    } finally {
      wrapper.unmount()
    }
  })

  it.each(['stacked', 'split'] as const)('keeps controls independent and supports keyboard card activation in the %s layout', async (layout) => {
    const wrapper = mount(GoalManagerPanel, {
      attachTo: globalThis.document.body,
      props: {
        layout,
        goals: [
          { ...goal, id: 'parent' },
          { ...goal, id: 'child', parentGoalId: 'parent', progressMode: 'manual', progressTarget: 10 },
          { ...goal, id: 'other' },
        ],
        documents: [document], allDocuments: [document],
      },
      global: { stubs: panelStubs },
    })
    try {
      await flushPromises()
      const childCard = wrapper.find('[data-goal-id="child"]')
      const otherCard = wrapper.find('[data-goal-id="other"]')
      await otherCard.trigger('click')
      for (const selector of [
        '.goal-name-input', '.goal-due-date input', '.goal-progress-setting select',
        '.goal-progress-setting input[type="number"]', '.goal-progress-setting input[type="text"]',
        '.goal-visibility icon-stub',
      ]) {
        await childCard.find(selector).trigger('click')
        expect(otherCard.classes()).toContain('active')
        expect(childCard.classes()).not.toContain('active')
      }
      await childCard.find('input[type="number"]').trigger('keydown', { key: 'Enter' })
      expect(otherCard.classes()).toContain('active')
      for (const key of ['Enter', ' ']) {
        await otherCard.trigger('click')
        await childCard.trigger('keydown', { key })
        expect(childCard.classes()).toContain('active')
        expect(otherCard.classes()).not.toContain('active')
      }

      await childCard.find('.goal-panel-toggle').trigger('click')
      expect(childCard.find('.goal-panel-toggle').attributes('aria-expanded')).toBe(layout === 'split' ? 'true' : 'false')
    } finally {
      wrapper.unmount()
    }
  })

  it('retains a subgoal habit configuration after reopening the manager', async () => {
    vi.mocked(getHabits).mockResolvedValue([{ id: 'h', name: 'Exercise', calendar: [] }] as any)
    const create = (goals: any[]) => mount(GoalManagerPanel, {
      props: { goals, documents: [], allDocuments: [] }, global: { stubs: panelStubs },
    })
    let wrapper = create([{ ...goal, parentGoalId: 'parent', progressMode: 'habit', progressTarget: 8 }])
    await flushPromises()
    const selectors = wrapper.findAll('.goal-progress-settings select')
    await selectors[1].setValue('h')
    await selectors[2].setValue('checkins')
    const dates = wrapper.findAll('.goal-progress-settings input[type="date"]')
    await dates[0].setValue('2026-10-01')
    await dates[1].setValue('2026-10-31')
    const emitted = wrapper.emitted('update:goals')!
    const saved = emitted[emitted.length - 1][0] as any[]
    expect(saved[0]).toMatchObject({ parentGoalId: 'parent', habitId: 'h', habitProgressMetric: 'checkins', habitStartDate: '2026-10-01', habitEndDate: '2026-10-31' })
    wrapper.unmount()
    wrapper = create(saved)
    await flushPromises()
    expect(wrapper.findAll('.goal-progress-settings select').map(select => (select.element as HTMLSelectElement).value)).toEqual(['habit', 'h', 'checkins'])
    wrapper.unmount()
  })

  it('renders document-group cards from the SQL snapshot without repeating the tree scan', async () => {
    const wrapper = mount(DocumentGroupManagerPanel, {
      props: {
        groups: [documentGroup],
        documents: [document],
        allDocuments: [document],
      },
      global: { stubs: panelStubs },
    })

    await flushPromises()
    await wrapper.find('.document-group-panel-toggle').trigger('click')

    expect(wrapper.find('.document-checkbox-list').exists()).toBe(true)
    expect(wrapper.find('.document-checkbox-name').text()).toBe('Instant document')
    expect(listDocsByPath).toHaveBeenCalledTimes(1)

    await wrapper.setProps({
      allDocuments: [
        document,
        {
          ...document,
          id: 'document-2',
          name: 'Fresh document',
          path: '/Fresh document',
        },
      ],
      documents: [
        document,
        {
          ...document,
          id: 'document-2',
          name: 'Fresh document',
          path: '/Fresh document',
        },
      ],
    })
    await flushPromises()

    expect(wrapper.text()).toContain('Fresh document')
    expect(listDocsByPath).toHaveBeenCalledTimes(1)
  })

  it('renders goal cards from the SQL snapshot without repeating the tree scan', async () => {
    const task = {
      id: 'task-1',
      type: 'block',
      title: 'Task',
      notebookId: document.notebookId,
      rootId: document.id,
      hPath: document.path,
      status: 'pending',
    } as any
    const wrapper = mount(GoalManagerPanel, {
      props: {
        goals: [goal],
        documents: [document],
        allDocuments: [document],
        tasks: [task],
      },
      global: { stubs: panelStubs },
    })

    await flushPromises()
    await wrapper.find('.goal-panel-toggle').trigger('click')

    expect(wrapper.find('.goal-checkbox-list').exists()).toBe(true)
    expect(wrapper.find('.goal-checkbox-name').text()).toBe('Instant document')
    expect(listDocsByPath).toHaveBeenCalledTimes(1)

    await wrapper.setProps({
      tasks: [{
        ...task,
        title: 'Updated task',
      }],
    })
    await flushPromises()

    expect(listDocsByPath).toHaveBeenCalledTimes(1)
  })
})
