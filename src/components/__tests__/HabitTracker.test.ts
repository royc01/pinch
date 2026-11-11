import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import HabitTracker from '../HabitTracker.vue';
import { getHabits, upsertHabit } from '@/api';
import { eventBus, Events } from '@/utils/eventBus';

enableAutoUnmount(afterEach);

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>();
  return {
    ...actual,
    getHabits: vi.fn(),
    saveHabits: vi.fn(),
    upsertHabit: vi.fn(),
    removeHabit: vi.fn(),
    reorderHabits: vi.fn(),
    getMoodData: vi.fn().mockResolvedValue({}),
    saveMoodData: vi.fn().mockResolvedValue(undefined),
    getEmojiConf: vi.fn().mockResolvedValue({}),
    lsNotebooks: vi.fn().mockResolvedValue({ notebooks: [] }),
    sql: vi.fn().mockResolvedValue([])
  };
});

vi.mock('@/composables/useRewards', () => ({
  useRewards: () => ({
    rewardSnapshot: {
      value: {
        level: 1,
        levelProgressPercent: 0,
        currentLevelXp: 0,
        nextLevelXp: 100,
        availableCoins: 0,
        recentEntries: []
      }
    }
  })
}));

vi.mock('@/rewardRepository', async importOriginal => ({
  ...await importOriginal<typeof import('@/rewardRepository')>(),
  awardHabitRewards: vi.fn().mockResolvedValue(undefined)
}));

vi.mock('@/composables/useGoals', () => ({
  useGoals: () => ({
    goalItems: { value: [] }
  })
}));

const HabitCardListStub = {
  props: ['sortedHabits'],
  emits: ['toggleHabit', 'showStats'],
  template: `
    <div class="habit-card-list-stub">
      <div v-if="!sortedHabits.length" class="habit-empty">暂无习惯</div>
      <div v-for="habit in sortedHabits" :key="habit.id" class="habit-row">
        <span class="habit-name">{{ habit.name }}</span>
        <span class="habit-streak">连续打卡:{{ habit.currentStreak }}天</span>
        <span class="habit-total">总打卡:{{ habit.totalCompletions }}次</span>
        <button class="habit-toggle" type="button" @click="$emit('toggleHabit', habit.id)">打卡</button>
        <button class="habit-stats" type="button" @click="$emit('showStats', habit)">详情</button>
      </div>
    </div>
  `
};

const HabitModalStub = {
  props: ['show'],
  emits: ['submit', 'close'],
  data() {
    return {
      name: ''
    };
  },
  template: `
    <div v-if="show" class="modal-overlay">
      <input class="habit-name-input" type="text" v-model="name" />
      <button
        class="modal-submit"
        type="button"
        @click="$emit('submit', {
          name,
          emoji: '📘',
          difficulty: 'medium',
          frequency: 'daily',
          timesPerDay: 1,
          usePomodoro: false,
          pomodoroDuration: 25
        })"
      >
        确定
      </button>
    </div>
  `
};

const PanelStub = {
  props: ['show'],
  template: '<div v-if="show"><slot /></div>'
};

const mountHabitTracker = async (realStatsPanel = false) => {
  const wrapper = mount(HabitTracker, {
    global: {
      stubs: {
        SyButton: { template: '<button type="button"><slot /></button>' },
        Icon: { template: '<span />' },
        WeekDates: { template: '<div data-test="week-dates" />' },
        HabitCardList: HabitCardListStub,
        HabitModal: HabitModalStub,
        HabitStatsPanel: realStatsPanel ? false : PanelStub,
        StatisticsPanel: PanelStub,
        RewardPanel: PanelStub,
        GoalPanel: PanelStub,
        MoodTrackerModal: PanelStub,
        MoodCalendarPanel: PanelStub,
        FocusTimerHost: {
          template: '<div data-test="focus-timer-host" />',
          methods: {
            open: vi.fn(),
            syncTarget: vi.fn()
          }
        },
        TaskManager: { template: '<div data-test="task-manager" />' }
      }
    }
  });
  await flushPromises();
  await wrapper.vm.$nextTick();
  return wrapper;
};

describe('HabitTracker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(upsertHabit).mockImplementation(async habit => [habit]);
  });

  it('renders the habit panel shell', async () => {
    vi.mocked(getHabits).mockResolvedValue([]);

    const wrapper = await mountHabitTracker();

    expect(wrapper.find('.habit-list').exists()).toBe(true);
    expect(wrapper.find('#add-habit-btn').exists()).toBe(true);
  });

  it('shows an empty state when no habits exist', async () => {
    vi.mocked(getHabits).mockResolvedValue([]);

    const wrapper = await mountHabitTracker();

    expect(wrapper.find('.habit-empty').text()).toBe('暂无习惯');
  });

  it('displays habits when they exist', async () => {
    vi.mocked(getHabits).mockResolvedValue([
      {
        id: '1',
        name: '晨跑',
        frequency: 'daily',
        difficulty: 'medium',
        completedToday: false,
        currentStreak: 3,
        totalCompletions: 5,
        calendar: [],
        createdAt: new Date().toISOString()
      }
    ]);

    const wrapper = await mountHabitTracker();

    expect(wrapper.find('.habit-name').text()).toBe('晨跑');
    expect(wrapper.text()).toContain('连续打卡:3天');
    expect(wrapper.text()).toContain('总打卡:5次');
  });

  it('adds a new habit', async () => {
    vi.mocked(getHabits).mockResolvedValue([]);

    const wrapper = await mountHabitTracker();
    await wrapper.find('#add-habit-btn').trigger('click');
    await wrapper.vm.$nextTick();

    await wrapper.find('input[type="text"]').setValue('读书');
    await wrapper.find('.modal-submit').trigger('click');
    await flushPromises();

    expect(upsertHabit).toHaveBeenCalledWith(
      expect.objectContaining({
          name: '读书',
          frequency: 'daily'
        })
    );
  });

  it('toggles habit completion', async () => {
    vi.mocked(getHabits).mockResolvedValue([
      {
        id: '1',
        name: '喝水',
        frequency: 'daily',
        difficulty: 'medium',
        completedToday: false,
        currentStreak: 0,
        totalCompletions: 0,
        timesPerDay: 2,
        calendar: [],
        createdAt: new Date().toISOString()
      }
    ]);

    const wrapper = await mountHabitTracker();
    const emitSpy = vi.spyOn(eventBus, 'emit');
    await wrapper.find('.habit-toggle').trigger('click');

    expect(emitSpy).toHaveBeenCalledWith(
      Events.HABITS_UPDATED,
      expect.objectContaining({
        source: 'habit-tracker',
        habits: [
          expect.objectContaining({
            id: '1',
            calendar: [expect.objectContaining({ completedCount: 1 })]
          })
        ]
      })
    );

    await flushPromises();

    expect(upsertHabit).toHaveBeenCalledWith(
      expect.objectContaining({
          id: '1',
          name: '喝水'
        })
    );
  });

  it.each(['daily', 'weekly3'] as const)('refreshes %s statistics after backfilling and cancelling a historical date', async frequency => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 3, 12));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(getHabits).mockResolvedValue([{
      id: 'backfill',
      name: '历史补卡',
      frequency,
      difficulty: 'medium',
      completedToday: false,
      currentStreak: 1,
      totalCompletions: 2,
      createdAt: '2026-10-01T00:00:00+08:00',
      statsMonthOffset: -1,
      calendar: [
        { date: '2026-10-27', completed: true, completedCount: 1, targetCount: 1 },
        { date: '2026-10-29', completed: true, completedCount: 1, targetCount: 1 }
      ]
    }]);
    vi.mocked(upsertHabit).mockImplementation(async habit => JSON.parse(JSON.stringify([habit])));
    const wrapper = await mountHabitTracker(true);

    try {
      await wrapper.find('.habit-stats').trigger('click');
      const panel = wrapper.findComponent({ name: 'HabitStatsPanel' });
      expect(panel.props('longestStreak').streak).toBe(1);
      const date = '.day[aria-label="2026-10-28"]';

      await wrapper.find(date).trigger('click');
      await flushPromises();

      expect(wrapper.find(date).classes()).toContain('completed');
      expect(panel.props('totalCompletions')).toBe(3);
      expect(panel.props('totalMonthCompletions')).toBe(0);
      expect(panel.props('longestStreak').streak).toBe(3);
      expect(upsertHabit).toHaveBeenCalledTimes(1);

      await wrapper.find(date).trigger('click');
      await flushPromises();

      expect(wrapper.find(date).classes()).not.toContain('completed');
      expect(panel.props('totalCompletions')).toBe(2);
      expect(panel.props('longestStreak').streak).toBe(1);
      expect(upsertHabit).toHaveBeenCalledTimes(2);
    } finally {
      wrapper.unmount();
      confirm.mockRestore();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});
