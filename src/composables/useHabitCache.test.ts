import { computed, nextTick, watchEffect } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useHabitCache } from './useHabitCache';

describe('habit date cache', () => {
  afterEach(() => vi.useRealTimers());

  it('does not make independent calendar views repeatedly invalidate each other', async () => {
    const { getCachedDate } = useHabitCache();
    let clock = new Date(2026, 9, 28).getTime();
    const renderA = vi.fn(() => {
      // Bound the old feedback loop so a regression cannot hang the test runner.
      if (renderA.mock.calls.length <= 5) getCachedDate(new Date(++clock));
    });
    const renderB = vi.fn(() => {
      if (renderB.mock.calls.length <= 5) getCachedDate(new Date(++clock));
    });
    const stopA = watchEffect(renderA);
    const stopB = watchEffect(renderB);

    try {
      await nextTick();
      expect(renderA).toHaveBeenCalledTimes(1);
      expect(renderB).toHaveBeenCalledTimes(1);
    } finally {
      stopA();
      stopB();
    }
  });

  it('does not schedule another render when a check-in populates or evicts cached dates', async () => {
    const { getCachedDate } = useHabitCache();
    const render = vi.fn(() => getCachedDate(new Date(2026, 9, 28)));
    const stop = watchEffect(render);

    try {
      for (let day = 1; day <= 1100; day++) {
        getCachedDate(new Date(2020, 0, day));
      }
      await nextTick();

      expect(render).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });

  it('keeps computed statistics cached while other views parse new dates', () => {
    const { getCachedDateParse } = useHabitCache();
    const calculate = vi.fn(() => [getCachedDateParse('2026-10-28').getTime()]);
    const statistics = computed(calculate);
    const result = statistics.value;

    getCachedDateParse('2026-10-29');

    expect(statistics.value).toBe(result);
    expect(calculate).toHaveBeenCalledTimes(1);
  });

  it('returns an independent date so callers cannot change future parses', () => {
    const { getCachedDateParse } = useHabitCache();
    const date = getCachedDateParse('2026-10-28');
    date.setDate(date.getDate() + 1);

    expect(getCachedDateParse('2026-10-28')).toEqual(new Date(2026, 9, 28));
  });

  it('refreshes today across midnight and after clearing the cache', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 28, 23, 59));
    const { getToday, clearCache } = useHabitCache();
    expect(getToday()).toBe('2026-10-28');

    vi.setSystemTime(new Date(2026, 9, 29, 0, 1));
    expect(getToday()).toBe('2026-10-29');

    vi.setSystemTime(new Date(2026, 9, 30, 0, 1));
    clearCache();
    expect(getToday()).toBe('2026-10-30');
  });

  it('refreshes date-dependent computed views when explicitly reset at midnight', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 28, 23, 59));
    const { getCachedDate, getToday, clearCache } = useHabitCache();
    const calendarDate = computed(() => getCachedDate(new Date()));
    const today = computed(getToday);
    expect(calendarDate.value).toBe('2026-10-28');
    expect(today.value).toBe('2026-10-28');

    vi.setSystemTime(new Date(2026, 9, 29, 0, 0, 1));
    clearCache();

    expect(calendarDate.value).toBe('2026-10-29');
    expect(today.value).toBe('2026-10-29');
  });
});
