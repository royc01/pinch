import { describe, expect, it } from 'vitest';
import type { FocusSessionRecord, Task } from '../api';
import { goalDateKey, goalFocusUnitMinutes } from './goalProgressValues';
import type { Goal } from '../goalRepository';
import { buildGoalProgressSummaries } from './goalProgress';

describe('goal progress', () => {
  it('caps each child contribution without losing its excess progress or history', () => {
    const goals: Goal[] = [
      { id: 'parent', name: 'Read', members: [] },
      { id: 'a', name: 'A', members: [], parentGoalId: 'parent', progressMode: 'manual', progressUnit: 'pages', progressCurrent: 20, progressTarget: 10,
        progressEntries: [{ id: 'entry', date: goalDateKey(), value: 20, createdAt: '2026-10-15T08:00:00Z' }] },
      { id: 'b', name: 'B', members: [], parentGoalId: 'parent', progressMode: 'manual', progressUnit: 'pages', progressCurrent: 0, progressTarget: 10 }
    ];
    const [parent, child] = buildGoalProgressSummaries(goals, []);
    expect(parent).toMatchObject({ progressCurrent: 10, progressTarget: 20, progressPercent: 50, status: 'in-progress' });
    expect(child).toMatchObject({ progressCurrent: 20, todayProgress: 20, status: 'completed' });
    expect(child.goal.progressEntries).toEqual(goals[1].progressEntries);
    expect(buildGoalProgressSummaries([{ ...goals[0] }, goals[1], { ...goals[2], progressCurrent: 10 }], [])[0])
      .toMatchObject({ progressCurrent: 20, progressTarget: 20, status: 'completed' });
  });

  it('requires every child to be completed even when mixed-unit progress rounds to 100', () => {
    const [parent] = buildGoalProgressSummaries([
      { id: 'parent', name: 'Learn', members: [] },
      { id: 'read', name: 'Read', members: [], parentGoalId: 'parent', progressMode: 'manual', progressUnit: 'pages', progressCurrent: 10, progressTarget: 10 },
      { id: 'study', name: 'Study', members: [], parentGoalId: 'parent', progressMode: 'focus', progressTarget: 100000 }
    ], [], [{ id: 'session', date: goalDateKey(), minutes: 99999, timestamp: 1, targetType: 'goal', targetId: 'study' }]);
    expect(parent.progressUnit).toBe('%');
    expect(parent.status).toBe('in-progress');
    expect(parent.subgoals[1].status).toBe('in-progress');
  });

  it('does not treat an empty child as completed', () => {
    const [parent] = buildGoalProgressSummaries([
      { id: 'parent', name: 'Read', members: [] },
      { id: 'done', name: 'Done', members: [], parentGoalId: 'parent', progressMode: 'manual', progressCurrent: 10, progressTarget: 10 },
      { id: 'empty', name: 'Empty', members: [], parentGoalId: 'parent', progressMode: 'manual', progressCurrent: 20, progressTarget: 0 }
    ], []);
    expect(parent).toMatchObject({ progressCurrent: 10, progressTarget: 10, status: 'in-progress' });
    expect(parent.subgoals[1].status).toBe('empty');
  });

  it('rolls book subgoals into a parent reading goal and keeps child history independent', () => {
    const goals: Goal[] = [
      { id: 'reading', name: '阅读', members: [], progressMode: 'tasks' },
      { id: 'book-a', name: '书 A', parentGoalId: 'reading', members: [], progressMode: 'manual', progressCurrent: 120, progressTarget: 320, progressUnit: '页', progressEntries: [{ id: 'a', date: goalDateKey(), value: 20, createdAt: '2026-10-15T08:00:00Z' }] },
      { id: 'book-b', name: '书 B', parentGoalId: 'reading', members: [], progressMode: 'manual', progressCurrent: 80, progressTarget: 280, progressUnit: '页', progressEntries: [{ id: 'b', date: goalDateKey(), value: 10, createdAt: '2026-10-15T08:00:00Z' }] }
    ];
    const summaries = buildGoalProgressSummaries(goals, []);
    const parent = summaries.find(summary => summary.goal.id === 'reading')!;
    expect(parent).toMatchObject({ derivedFromSubgoals: true, progressCurrent: 200, progressTarget: 600, progressPercent: 33, todayProgress: 30, status: 'in-progress' });
    expect(parent.subgoals.map(summary => summary.goal.id)).toEqual(['book-a', 'book-b']);
  });

  it('starts a focus goal with no task scope and counts direct sessions in hours', () => {
    const goal: Goal = { id: 'g', name: 'Study', members: [], progressMode: 'focus', progressUnit: '小时', progressTarget: 2 };
    expect(goalFocusUnitMinutes(goal)).toBe(60);
    expect(buildGoalProgressSummaries([goal], [])[0].status).toBe('in-progress');
    const records: FocusSessionRecord[] = [
      { id: 'today', date: goalDateKey(), minutes: 30, timestamp: 1, targetType: 'goal', targetId: 'g' },
      { id: 'old', date: '2020-01-01', minutes: 60, timestamp: 2, targetType: 'goal', targetId: 'g' },
      { id: 'other', date: goalDateKey(), minutes: 60, timestamp: 3, targetType: 'goal', targetId: 'other' }
    ];
    expect(buildGoalProgressSummaries([goal], [], records)[0]).toMatchObject({ focusMinutes: 90, progressCurrent: 1.5, todayProgress: 0.5, progressPercent: 75 });
  });

  it('retains archived task focus, deduplicates sessions and caps percentage on exceeding target', () => {
    const goal: Goal = { id: 'g', name: 'Study', members: [], taskMembers: [{ taskId: 'task' }], progressMode: 'focus', progressTarget: 30 };
    const task = { id: 'task', blockId: 'block', type: 'block', archived: true } as Task;
    const record: FocusSessionRecord = { id: 'session', date: goalDateKey(), minutes: 25, timestamp: 1, targetType: 'task', targetId: 'task', targetBlockId: 'block' };
    const direct: FocusSessionRecord = { ...record, id: 'direct', targetType: 'goal', targetId: 'g' };
    const [summary] = buildGoalProgressSummaries([goal], [task], [record, record, direct]);
    expect(summary).toMatchObject({ focusMinutes: 50, progressCurrent: 50, progressPercent: 100, status: 'completed' });
    expect(buildGoalProgressSummaries([goal], [task], [record])[0].status).toBe('in-progress');
  });
  it('counts active top-level tasks by goal member documents', () => {
    const goals: Goal[] = [
      {
        id: 'goal-1',
        name: 'Project Alpha',
        members: [
          {
            notebookId: 'nb-1',
            documentId: 'doc-1'
          },
          {
            notebookId: 'nb-1',
            documentId: 'doc-2'
          }
        ]
      }
    ];

    const tasks = [
      {
        id: 'task-1',
        type: 'block',
        title: 'Done',
        status: 'completed',
        priority: 'none',
        tags: [],
        rootId: 'doc-1',
        notebookId: 'nb-1',
        createdAt: '2026-04-20T00:00:00.000Z',
        updatedAt: '2026-04-20T00:00:00.000Z'
      },
      {
        id: 'task-2',
        type: 'block',
        title: 'Doing',
        status: 'in-progress',
        priority: 'none',
        tags: [],
        rootId: 'doc-1',
        notebookId: 'nb-1',
        createdAt: '2026-04-20T00:00:00.000Z',
        updatedAt: '2026-04-20T00:00:00.000Z'
      },
      {
        id: 'task-3',
        type: 'block',
        title: 'Cancelled',
        status: 'cancelled',
        priority: 'none',
        tags: [],
        rootId: 'doc-2',
        notebookId: 'nb-1',
        createdAt: '2026-04-20T00:00:00.000Z',
        updatedAt: '2026-04-20T00:00:00.000Z'
      },
      {
        id: 'task-4',
        type: 'block',
        title: 'Archived',
        status: 'completed',
        priority: 'none',
        tags: [],
        rootId: 'doc-2',
        notebookId: 'nb-1',
        archived: true,
        createdAt: '2026-04-20T00:00:00.000Z',
        updatedAt: '2026-04-20T00:00:00.000Z'
      },
      {
        id: 'task-5',
        type: 'block',
        title: 'Outside Goal',
        status: 'completed',
        priority: 'none',
        tags: [],
        rootId: 'doc-3',
        notebookId: 'nb-1',
        createdAt: '2026-04-20T00:00:00.000Z',
        updatedAt: '2026-04-20T00:00:00.000Z'
      }
    ] as Task[];

    const [summary] = buildGoalProgressSummaries(goals, tasks);

    expect(summary.documentCount).toBe(2);
    expect(summary.taskMemberCount).toBe(0);
    expect(summary.totalTasks).toBe(2);
    expect(summary.completedTasks).toBe(1);
    expect(summary.progressPercent).toBe(50);
    expect(summary.status).toBe('in-progress');
  });

  it('counts direct task members without double-counting document tasks', () => {
    const goals: Goal[] = [
      {
        id: 'goal-direct',
        name: 'Direct Goal',
        members: [
          {
            notebookId: 'nb-1',
            documentId: 'doc-1'
          }
        ],
        taskMembers: [
          {
            taskId: 'task-1'
          },
          {
            taskId: 'task-3'
          }
        ]
      }
    ];

    const tasks = [
      {
        id: 'task-1',
        type: 'block',
        title: 'Document and direct',
        status: 'completed',
        priority: 'none',
        tags: [],
        rootId: 'doc-1',
        notebookId: 'nb-1',
        createdAt: '2026-04-20T00:00:00.000Z',
        updatedAt: '2026-04-20T00:00:00.000Z'
      },
      {
        id: 'task-2',
        type: 'block',
        title: 'Document only',
        status: 'pending',
        priority: 'none',
        tags: [],
        rootId: 'doc-1',
        notebookId: 'nb-1',
        createdAt: '2026-04-20T00:00:00.000Z',
        updatedAt: '2026-04-20T00:00:00.000Z'
      },
      {
        id: 'task-3',
        type: 'block',
        title: 'Direct only',
        status: 'completed',
        priority: 'none',
        tags: [],
        rootId: 'doc-2',
        notebookId: 'nb-1',
        createdAt: '2026-04-20T00:00:00.000Z',
        updatedAt: '2026-04-20T00:00:00.000Z'
      }
    ] as Task[];

    const [summary] = buildGoalProgressSummaries(goals, tasks);

    expect(summary.documentCount).toBe(1);
    expect(summary.taskMemberCount).toBe(2);
    expect(summary.totalTasks).toBe(3);
    expect(summary.completedTasks).toBe(2);
    expect(summary.progressPercent).toBe(67);
    expect(summary.status).toBe('in-progress');
  });

  it('keeps empty goals empty when no documents are selected', () => {
    const goals: Goal[] = [
      {
        id: 'goal-2',
        name: 'Empty Goal',
        members: []
      }
    ];

    const [summary] = buildGoalProgressSummaries(goals, []);

    expect(summary.documentCount).toBe(0);
    expect(summary.taskMemberCount).toBe(0);
    expect(summary.totalTasks).toBe(0);
    expect(summary.completedTasks).toBe(0);
    expect(summary.progressPercent).toBe(0);
    expect(summary.status).toBe('empty');
  });

  it('counts recurring task templates without counting virtual instances', () => {
    const goals: Goal[] = [
      {
        id: 'goal-repeat',
        name: 'Repeat Goal',
        members: [
          {
            notebookId: 'nb-1',
            documentId: 'doc-1'
          }
        ],
        taskMembers: [
          {
            taskId: 'template-task-1',
            blockId: 'template-block-1'
          }
        ]
      }
    ];

    const tasks = [
      {
        id: 'template-task-1',
        type: 'block',
        title: 'Daily review',
        status: 'completed',
        priority: 'none',
        tags: [],
        blockId: 'template-block-1',
        rootId: 'doc-1',
        notebookId: 'nb-1',
        repeatSeriesId: 'series-1',
        repeatFrequency: 'daily',
        isVirtual: false,
        createdAt: '2026-07-05T00:00:00.000Z',
        updatedAt: '2026-07-05T00:00:00.000Z'
      },
      {
        id: 'series-1:2026-07-06',
        taskId: 'template-task-1',
        sourceBlockId: 'template-block-1',
        type: 'block',
        title: 'Daily review',
        status: 'in-progress',
        priority: 'none',
        tags: [],
        rootId: 'doc-1',
        notebookId: 'nb-1',
        repeatSeriesId: 'series-1',
        repeatFrequency: 'daily',
        repeatInstanceDate: '2026-07-06',
        isVirtual: true,
        createdAt: '2026-07-05T00:00:00.000Z',
        updatedAt: '2026-07-05T00:00:00.000Z'
      }
    ] as Task[];

    const [summary] = buildGoalProgressSummaries(goals, tasks);

    expect(summary.totalTasks).toBe(1);
    expect(summary.completedTasks).toBe(1);
    expect(summary.progressPercent).toBe(100);
    expect(summary.status).toBe('completed');
  });

  it('uses manual progress values and sums only today\'s entries', () => {
    const today = new Date();
    const todayKey = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');
    const [summary] = buildGoalProgressSummaries([{
      id: 'manual', name: '刷题', members: [], progressMode: 'manual', progressCurrent: 12,
      progressTarget: 100, progressUnit: '题', progressEntries: [
        { id: 'today', date: todayKey, value: 4, createdAt: today.toISOString() },
        { id: 'old', date: '2020-01-01', value: 8, createdAt: today.toISOString() }
      ]
    }], []);

    expect(summary.progressPercent).toBe(12);
    expect(summary.progressCurrent).toBe(12);
    expect(summary.progressTarget).toBe(100);
    expect(summary.todayProgress).toBe(4);
    expect(summary.status).toBe('in-progress');
  });

  it('aggregates focus minutes from tasks in a focus goal', () => {
    const [summary] = buildGoalProgressSummaries([{
      id: 'focus', name: '学习', members: [{ notebookId: 'nb-1', documentId: 'doc-1' }],
      progressMode: 'focus', progressTarget: 60, progressUnit: '分钟'
    }], [{
      id: 'task-1', blockId: 'block-1', type: 'block', title: '阅读', status: 'pending', priority: 'none', tags: [],
      rootId: 'doc-1', notebookId: 'nb-1', createdAt: '2026-01-01', updatedAt: '2026-01-01'
    } as Task], [{
      id: 'focus-1', date: '2026-01-01', minutes: 25, timestamp: 1, targetType: 'task', targetId: 'task-1'
    }]);

    expect(summary.focusMinutes).toBe(25);
    expect(summary.progressCurrent).toBe(25);
    expect(summary.progressPercent).toBe(42);
    expect(summary.status).toBe('in-progress');
  });
});
