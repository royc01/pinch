import { ref } from 'vue';

export function useHabitCache() {
  // These are implementation caches, not UI state. Reactive writes here can
  // make calendar/statistics renders repeatedly invalidate each other.
  const dateCache = new Map<number, string>();
  const dateParseCache = new Map<string, number>();
  // Only an explicit reset (for example at midnight) invalidates date views.
  const cacheVersion = ref(0);
  let todayCache: string | null = null;
  let todayCacheTime = 0;
  const CACHE_DURATION = 60000;
  const MAX_CACHE_SIZE = 1000;

  const getCachedDate = (date: Date): string => {
    void cacheVersion.value;
    const key = date.getTime();
    if (!dateCache.has(key)) {
      const formatted = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      dateCache.set(key, formatted);
      if (dateCache.size > MAX_CACHE_SIZE) {
        const firstKey = dateCache.keys().next().value!;
        dateCache.delete(firstKey);
      }
    }
    return dateCache.get(key)!;
  };

  const getCachedDateParse = (dateStr: string): Date => {
    void cacheVersion.value;
    if (!dateParseCache.has(dateStr)) {
      const [year, month, day] = dateStr.split('-').map(Number);
      dateParseCache.set(dateStr, new Date(year, month - 1, day).getTime());
      if (dateParseCache.size > MAX_CACHE_SIZE) {
        dateParseCache.delete(dateParseCache.keys().next().value!);
      }
    }
    // Date is mutable; never expose the cached value to callers.
    return new Date(dateParseCache.get(dateStr)!);
  };

  const getToday = (): string => {
    void cacheVersion.value;
    const now = Date.now();
    if (now - todayCacheTime > CACHE_DURATION || !todayCache) {
      const today = new Date();
      todayCache = getCachedDate(today);
      todayCacheTime = now;
    }
    return todayCache;
  };

  const clearCache = (): void => {
    dateCache.clear();
    dateParseCache.clear();
    todayCache = null;
    todayCacheTime = 0;
    cacheVersion.value++;
  };

  return {
    getCachedDate,
    getCachedDateParse,
    getToday,
    clearCache
  };
}
