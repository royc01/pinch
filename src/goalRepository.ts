import {
  loadDocumentGroups,
  loadDocumentGroupsStrict,
  type DocumentGroup,
  type DocumentGroupMember
} from './documentGroupRepository';
import { usePlugin } from './main';
import { eventBus, Events } from './utils/eventBus';
import { setTaskGoalMembership, type GoalTaskSource } from './utils/goalTaskMembership';
import { enqueueStorageMutation } from './storageMutationCoordinator';
import { isMissingPluginStorageValue, isPluginLifecycleEndedError } from './utils/pluginStorage';
import { isGoalProgressDate } from './utils/goalProgressValues';

export interface GoalTaskMember {
  taskId: string;
  blockId?: string;
  repeatSeriesId?: string;
  notebookId?: string;
  rootId?: string;
  title?: string;
  addedAt?: string;
}

export type GoalProgressMode = 'tasks' | 'manual' | 'focus' | 'habit';

export interface GoalProgressEntry {
  id: string;
  date: string;
  value: number;
  createdAt: string;
  note?: string;
}

export interface Goal {
  id: string;
  name: string;
  emoji?: string;
  /** Hide this goal from task source pickers while keeping it manageable here. */
  hidden?: boolean;
  members: DocumentGroupMember[];
  excludedDocumentKeys?: string[];
  taskMembers?: GoalTaskMember[];
  excludedTaskMembers?: GoalTaskMember[];
  order?: number;
  dueDate?: string;
  /** How this goal calculates its progress. Existing goals default to tasks. */
  progressMode?: GoalProgressMode;
  /** Current value for manual goals. For focus goals this is derived at runtime. */
  progressCurrent?: number;
  /** Target value for manual/focus goals. */
  progressTarget?: number;
  /** Optional unit displayed beside manual/focus values. */
  progressUnit?: string;
  /** Manual progress adjustments, retained for today's summary and history. */
  progressEntries?: GoalProgressEntry[];
  /** Paused goals keep their progress but are excluded from active views. */
  paused?: boolean;
  createdAt?: string;
  updatedAt?: string;
  /** Optional one-level parent goal. Child goals roll up into their parent. */
  parentGoalId?: string;
  habitId?: string;
  habitProgressMetric?: 'days' | 'checkins';
  /** Inclusive local calendar dates; absent bounds include all recorded history. */
  habitStartDate?: string;
  habitEndDate?: string;
}

interface GoalStorage {
  version: number;
  goals: Goal[];
  updatedAt: string;
}

const GOALS_STORAGE_KEY = 'Pinch-goals.json';
const GOALS_STORAGE_VERSION = 5;

let goalsCache: Goal[] | null = null;
let goalsReadFailure: Error | null = null;

function cloneGoal(goal: Goal): Goal {
  return {
    ...goal,
    hidden: goal.hidden === true ? true : undefined,
    members: goal.members.map(member => ({ ...member })),
    excludedDocumentKeys: goal.excludedDocumentKeys ? [...goal.excludedDocumentKeys] : undefined,
    taskMembers: goal.taskMembers ? goal.taskMembers.map(member => ({ ...member })) : undefined,
    excludedTaskMembers: goal.excludedTaskMembers
      ? goal.excludedTaskMembers.map(member => ({ ...member }))
      : undefined,
    progressMode: goal.progressMode || 'tasks',
    progressCurrent: typeof goal.progressCurrent === 'number' ? goal.progressCurrent : undefined,
    progressTarget: typeof goal.progressTarget === 'number' ? goal.progressTarget : undefined,
    progressUnit: goal.progressUnit,
    progressEntries: goal.progressEntries
      ? goal.progressEntries.map(entry => ({ ...entry }))
      : undefined,
    paused: goal.paused === true ? true : undefined,
    parentGoalId: goal.parentGoalId
  };
}

function cloneGoals(goals: Goal[]): Goal[] {
  return goals.map(cloneGoal);
}

function requireGoalPlugin(): NonNullable<ReturnType<typeof usePlugin>> {
  const plugin = usePlugin();
  if (!plugin) {
    throw new Error('[Goals] Plugin is not initialized');
  }
  return plugin;
}

function enqueueGoalMutation<T>(work: () => Promise<T>): Promise<T> {
  return enqueueStorageMutation(GOALS_STORAGE_KEY, work);
}

function markGoalReadFailure(error: unknown): Error {
  const normalized = error instanceof Error ? error : new Error(String(error));
  goalsReadFailure ||= normalized;
  return normalized;
}

function assertGoalsHealthy(): void {
  if (goalsReadFailure) {
    throw new Error(
      `Cannot mutate ${GOALS_STORAGE_KEY} until a successful reload; last read failed: ${goalsReadFailure.message}`
    );
  }
}

function cloneGoalMembers(members: DocumentGroupMember[]): DocumentGroupMember[] {
  return members.map(member => ({ ...member }));
}

function cloneGoalTaskMembers(members: GoalTaskMember[] | undefined): GoalTaskMember[] {
  return normalizeGoalTaskMembers(members);
}

function normalizeGoalMembers(input: unknown): DocumentGroupMember[] {
  if (!Array.isArray(input)) {
    return [];
  }

  const normalized: DocumentGroupMember[] = [];
  const seen = new Set<string>();

  for (const raw of input) {
    if (!raw || typeof raw !== 'object') {
      continue;
    }

    const member = raw as Record<string, unknown>;
    const documentId = typeof member.documentId === 'string' ? member.documentId.trim() : '';
    const notebookId = typeof member.notebookId === 'string' ? member.notebookId.trim() : '';
    if (!documentId || !notebookId) {
      continue;
    }

    const key = `${notebookId}:${documentId}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);

    const name = typeof member.name === 'string' && member.name.trim().length > 0
      ? member.name.trim()
      : undefined;
    const path = typeof member.path === 'string' && member.path.trim().length > 0
      ? member.path.trim()
      : undefined;

    normalized.push({
      documentId,
      notebookId,
      name,
      path
    });
  }

  return normalized;
}

function normalizeExcludedDocumentKeys(input: unknown): string[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const keys = Array.from(new Set(input
    .filter((key): key is string => typeof key === 'string')
    .map(key => key.trim())
    .filter(key => /^[^:\s]+:[^:\s]+$/.test(key))));
  return keys.length > 0 ? keys : undefined;
}

function normalizeGoalTaskMembers(input: unknown): GoalTaskMember[] {
  if (!Array.isArray(input)) {
    return [];
  }

  const normalized: GoalTaskMember[] = [];
  const seen = new Set<string>();

  for (const raw of input) {
    if (!raw || typeof raw !== 'object') {
      continue;
    }

    const member = raw as Record<string, unknown>;
    const taskId = typeof member.taskId === 'string' ? member.taskId.trim() : '';
    if (!taskId || seen.has(taskId)) {
      continue;
    }
    seen.add(taskId);

    const blockId = typeof member.blockId === 'string' && member.blockId.trim().length > 0
      ? member.blockId.trim()
      : undefined;
    const repeatSeriesId = typeof member.repeatSeriesId === 'string' && member.repeatSeriesId.trim().length > 0
      ? member.repeatSeriesId.trim()
      : undefined;
    const notebookId = typeof member.notebookId === 'string' && member.notebookId.trim().length > 0
      ? member.notebookId.trim()
      : undefined;
    const rootId = typeof member.rootId === 'string' && member.rootId.trim().length > 0
      ? member.rootId.trim()
      : undefined;
    const title = typeof member.title === 'string' && member.title.trim().length > 0
      ? member.title.trim()
      : undefined;
    const addedAt = typeof member.addedAt === 'string' && member.addedAt.trim().length > 0
      ? member.addedAt.trim()
      : undefined;

    normalized.push({
      taskId,
      blockId,
      repeatSeriesId,
      notebookId,
      rootId,
      title,
      addedAt
    });
  }

  return normalized;
}

function normalizeGoalProgressEntries(input: unknown): GoalProgressEntry[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap((raw, index) => {
    if (!raw || typeof raw !== 'object') return [];
    const entry = raw as Record<string, unknown>;
    const date = typeof entry.date === 'string' ? entry.date.trim() : '';
    const value = typeof entry.value === 'number' ? entry.value : Number(entry.value);
    if (!isGoalProgressDate(date) || !Number.isFinite(value) || value === 0) return [];
    const id = typeof entry.id === 'string' && entry.id.trim()
      ? entry.id.trim()
      : `progress-${date}-${index}`;
    const createdAt = typeof entry.createdAt === 'string' && entry.createdAt.trim()
      ? entry.createdAt.trim()
      : new Date().toISOString();
    const note = typeof entry.note === 'string' && entry.note.trim() ? entry.note.trim() : undefined;
    return [{ id, date, value, createdAt, note }];
  });
}

function resolveLegacyGoalMembers(
  raw: Record<string, unknown>,
  legacyGroupsById: Map<string, DocumentGroup>
): DocumentGroupMember[] {
  const documentGroupId = typeof raw.documentGroupId === 'string' ? raw.documentGroupId.trim() : '';
  if (!documentGroupId) {
    return [];
  }

  const legacyGroup = legacyGroupsById.get(documentGroupId);
  if (!legacyGroup || !Array.isArray(legacyGroup.members)) {
    return [];
  }

  return cloneGoalMembers(normalizeGoalMembers(legacyGroup.members));
}

function normalizeGoal(input: unknown, legacyGroupsById: Map<string, DocumentGroup>): Goal | null {
  if (!input || typeof input !== 'object') {
    return null;
  }

  const raw = input as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const emoji = typeof raw.emoji === 'string' ? raw.emoji.trim() : '';
  if (!id || !name) {
    return null;
  }

  const explicitMembers = normalizeGoalMembers(raw.members);
  const members = explicitMembers.length > 0
    ? explicitMembers
    : resolveLegacyGoalMembers(raw, legacyGroupsById);

  const dueDate = typeof raw.dueDate === 'string' ? raw.dueDate.trim() : '';
  const parentGoalId = typeof raw.parentGoalId === 'string' && raw.parentGoalId.trim()
    ? raw.parentGoalId.trim()
    : undefined;
  const progressMode = raw.progressMode === 'manual' || raw.progressMode === 'focus' || raw.progressMode === 'habit'
    ? raw.progressMode
    : 'tasks';
  const progressCurrent = typeof raw.progressCurrent === 'number'
    ? raw.progressCurrent
    : Number(raw.progressCurrent);
  const progressTarget = typeof raw.progressTarget === 'number'
    ? raw.progressTarget
    : Number(raw.progressTarget);
  const progressUnit = typeof raw.progressUnit === 'string' && raw.progressUnit.trim()
    ? raw.progressUnit.trim()
    : undefined;
  return {
    id,
    name,
    emoji: emoji || undefined,
    hidden: raw.hidden === true,
    members,
    excludedDocumentKeys: normalizeExcludedDocumentKeys(raw.excludedDocumentKeys),
    taskMembers: normalizeGoalTaskMembers(raw.taskMembers),
    excludedTaskMembers: normalizeGoalTaskMembers(raw.excludedTaskMembers),
    order: typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : undefined,
    dueDate: dueDate || undefined,
    progressMode,
    progressCurrent: Number.isFinite(progressCurrent) && progressCurrent >= 0 ? progressCurrent : undefined,
    progressTarget: Number.isFinite(progressTarget) && progressTarget > 0 ? progressTarget : undefined,
    progressUnit,
    progressEntries: normalizeGoalProgressEntries(raw.progressEntries),
    paused: raw.paused === true,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : undefined,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
    parentGoalId,
    habitId: typeof raw.habitId === 'string' ? raw.habitId.trim() || undefined : undefined,
    habitProgressMetric: raw.habitProgressMetric === 'checkins' ? 'checkins' : 'days',
    habitStartDate: typeof raw.habitStartDate === 'string' && isGoalProgressDate(raw.habitStartDate) ? raw.habitStartDate : undefined,
    habitEndDate: typeof raw.habitEndDate === 'string' && isGoalProgressDate(raw.habitEndDate) ? raw.habitEndDate : undefined
  };
}

function compareGoals(left: Goal, right: Goal): number {
  const leftOrder = typeof left.order === 'number' ? left.order : Number.MAX_SAFE_INTEGER;
  const rightOrder = typeof right.order === 'number' ? right.order : Number.MAX_SAFE_INTEGER;
  if (leftOrder !== rightOrder) {
    return leftOrder - rightOrder;
  }

  const leftCreatedAt = left.createdAt || '';
  const rightCreatedAt = right.createdAt || '';
  if (leftCreatedAt && rightCreatedAt && leftCreatedAt !== rightCreatedAt) {
    return leftCreatedAt.localeCompare(rightCreatedAt);
  }

  return left.id.localeCompare(right.id);
}

function hasLegacyGoalShape(input: unknown): boolean {
  if (!input || typeof input !== 'object') {
    return false;
  }

  const raw = input as Record<string, unknown>;
  const documentGroupId = typeof raw.documentGroupId === 'string' ? raw.documentGroupId.trim() : '';
  return documentGroupId.length > 0;
}

function assertValidGoalMembers(input: unknown, goalIndex: number): void {
  if (input === undefined) {
    return;
  }
  if (!Array.isArray(input)) {
    throw new Error(`[Goals] Invalid members for goal at index ${goalIndex}`);
  }
  input.forEach((raw, memberIndex) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`[Goals] Invalid member at index ${goalIndex}:${memberIndex}`);
    }
    const member = raw as Record<string, unknown>;
    if (
      typeof member.documentId !== 'string'
      || !member.documentId.trim()
      || typeof member.notebookId !== 'string'
      || !member.notebookId.trim()
    ) {
      throw new Error(`[Goals] Invalid member at index ${goalIndex}:${memberIndex}`);
    }
    for (const key of ['name', 'path']) {
      if (member[key] !== undefined && typeof member[key] !== 'string') {
        throw new Error(`[Goals] Invalid member ${key} at index ${goalIndex}:${memberIndex}`);
      }
    }
  });
}

function assertValidGoalTaskMembers(input: unknown, goalIndex: number, field: string): void {
  if (input === undefined) {
    return;
  }
  if (!Array.isArray(input)) {
    throw new Error(`[Goals] Invalid ${field} for goal at index ${goalIndex}`);
  }
  input.forEach((raw, memberIndex) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`[Goals] Invalid ${field} member at index ${goalIndex}:${memberIndex}`);
    }
    const member = raw as Record<string, unknown>;
    if (typeof member.taskId !== 'string' || !member.taskId.trim()) {
      throw new Error(`[Goals] Invalid ${field} member at index ${goalIndex}:${memberIndex}`);
    }
    for (const key of ['blockId', 'repeatSeriesId', 'notebookId', 'rootId', 'title', 'addedAt']) {
      if (member[key] !== undefined && typeof member[key] !== 'string') {
        throw new Error(`[Goals] Invalid ${field}.${key} at index ${goalIndex}:${memberIndex}`);
      }
    }
  });
}

function assertValidGoals(input: unknown): asserts input is unknown[] {
  if (!Array.isArray(input)) {
    throw new Error('[Goals] Invalid data format, expected goals array');
  }
  input.forEach((raw, goalIndex) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`[Goals] Invalid goal at index ${goalIndex}`);
    }
    const goal = raw as Record<string, unknown>;
    if (
      typeof goal.id !== 'string'
      || !goal.id.trim()
      || typeof goal.name !== 'string'
      || !goal.name.trim()
    ) {
      throw new Error(`[Goals] Invalid goal at index ${goalIndex}`);
    }
    assertValidGoalMembers(goal.members, goalIndex);
    assertValidGoalTaskMembers(goal.taskMembers, goalIndex, 'taskMembers');
    assertValidGoalTaskMembers(goal.excludedTaskMembers, goalIndex, 'excludedTaskMembers');
    if (goal.excludedDocumentKeys !== undefined) {
      if (!Array.isArray(goal.excludedDocumentKeys)) {
        throw new Error(`[Goals] Invalid exclusions for goal at index ${goalIndex}`);
      }
      goal.excludedDocumentKeys.forEach((key, keyIndex) => {
        if (typeof key !== 'string' || !/^[^:\s]+:[^:\s]+$/.test(key.trim())) {
          throw new Error(`[Goals] Invalid exclusion at index ${goalIndex}:${keyIndex}`);
        }
      });
    }
    if (goal.documentGroupId !== undefined && (typeof goal.documentGroupId !== 'string' || !goal.documentGroupId.trim())) {
      throw new Error(`[Goals] Invalid legacy document group for goal at index ${goalIndex}`);
    }
    if (goal.emoji !== undefined && typeof goal.emoji !== 'string') {
      throw new Error(`[Goals] Invalid emoji for goal at index ${goalIndex}`);
    }
    if (goal.hidden !== undefined && typeof goal.hidden !== 'boolean') {
      throw new Error(`[Goals] Invalid hidden for goal at index ${goalIndex}`);
    }
    if (goal.order !== undefined && (typeof goal.order !== 'number' || !Number.isFinite(goal.order))) {
      throw new Error(`[Goals] Invalid order for goal at index ${goalIndex}`);
    }
    if (goal.dueDate !== undefined && typeof goal.dueDate !== 'string') {
      throw new Error(`[Goals] Invalid dueDate for goal at index ${goalIndex}`);
    }
    if (goal.progressMode !== undefined && goal.progressMode !== 'tasks' && goal.progressMode !== 'manual' && goal.progressMode !== 'focus' && goal.progressMode !== 'habit') {
      throw new Error(`[Goals] Invalid progressMode for goal at index ${goalIndex}`);
    }
    if (goal.habitId !== undefined && (typeof goal.habitId !== 'string' || !goal.habitId.trim())) {
      throw new Error(`[Goals] Invalid habitId for goal at index ${goalIndex}`);
    }
    if (goal.habitProgressMetric !== undefined && goal.habitProgressMetric !== 'days' && goal.habitProgressMetric !== 'checkins') {
      throw new Error(`[Goals] Invalid habitProgressMetric for goal at index ${goalIndex}`);
    }
    for (const key of ['habitStartDate', 'habitEndDate']) {
      if (goal[key] !== undefined && (typeof goal[key] !== 'string' || !isGoalProgressDate(goal[key] as string))) {
        throw new Error(`[Goals] Invalid ${key} for goal at index ${goalIndex}`);
      }
    }
    if (goal.habitStartDate && goal.habitEndDate && goal.habitStartDate > goal.habitEndDate) {
      throw new Error(`[Goals] Invalid habit date range for goal at index ${goalIndex}`);
    }
    for (const key of ['progressCurrent', 'progressTarget']) {
      if (goal[key] !== undefined && (typeof goal[key] !== 'number' || !Number.isFinite(goal[key] as number) || (key === 'progressTarget' && (goal[key] as number) <= 0) || (key === 'progressCurrent' && (goal[key] as number) < 0))) {
        throw new Error(`[Goals] Invalid ${key} for goal at index ${goalIndex}`);
      }
    }
    if (goal.progressUnit !== undefined && typeof goal.progressUnit !== 'string') {
      throw new Error(`[Goals] Invalid progressUnit for goal at index ${goalIndex}`);
    }
    if (goal.paused !== undefined && typeof goal.paused !== 'boolean') {
      throw new Error(`[Goals] Invalid paused for goal at index ${goalIndex}`);
    }
    if (goal.parentGoalId !== undefined && (typeof goal.parentGoalId !== 'string' || !goal.parentGoalId.trim())) {
      throw new Error(`[Goals] Invalid parentGoalId for goal at index ${goalIndex}`);
    }
    if (goal.progressEntries !== undefined) {
      if (!Array.isArray(goal.progressEntries)) {
        throw new Error(`[Goals] Invalid progressEntries for goal at index ${goalIndex}`);
      }
      goal.progressEntries.forEach((entry, entryIndex) => {
        if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.id.trim()
          || typeof entry.date !== 'string' || !isGoalProgressDate(entry.date)
          || typeof entry.value !== 'number' || !Number.isFinite(entry.value) || entry.value === 0
          || typeof entry.createdAt !== 'string') {
          throw new Error(`[Goals] Invalid progress entry at index ${goalIndex}:${entryIndex}`);
        }
        if (entry.note !== undefined && typeof entry.note !== 'string') {
          throw new Error(`[Goals] Invalid progress entry note at index ${goalIndex}:${entryIndex}`);
        }
      });
    }
    for (const key of ['createdAt', 'updatedAt']) {
      if (goal[key] !== undefined && typeof goal[key] !== 'string') {
        throw new Error(`[Goals] Invalid ${key} for goal at index ${goalIndex}`);
      }
    }
  });
}

interface ParsedGoalStorage {
  goals: unknown[];
  version: number;
  needsLegacyGroups: boolean;
}

function parseGoalStorage(raw: unknown, strict: boolean): ParsedGoalStorage {
  if (isMissingPluginStorageValue(raw)) {
    return { goals: [], version: GOALS_STORAGE_VERSION, needsLegacyGroups: false };
  }

  const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const isLegacyArray = Array.isArray(parsed);
  const storage = !isLegacyArray && parsed && typeof parsed === 'object'
    ? parsed as Partial<GoalStorage>
    : null;
  const goals = isLegacyArray ? parsed : storage?.goals;
  if (!Array.isArray(goals)) {
    throw new Error('[Goals] Invalid data format');
  }
  if (strict) {
    assertValidGoals(goals);
  }
  const version = isLegacyArray
    ? 0
    : (typeof storage?.version === 'number' ? storage.version : 0);
  return {
    goals,
    version,
    needsLegacyGroups: goals.some(hasLegacyGoalShape)
  };
}

async function readGoalStorage(strict: boolean): Promise<ParsedGoalStorage> {
  const plugin = requireGoalPlugin();
  return parseGoalStorage(await plugin.loadData(GOALS_STORAGE_KEY), strict);
}

async function readAndNormalizeGoals(strict: boolean): Promise<{ goals: Goal[]; needsMigration: boolean }> {
  const storage = await readGoalStorage(strict);
  const legacyGroups = storage.needsLegacyGroups
    ? await (strict ? loadDocumentGroupsStrict() : loadDocumentGroups())
    : [];
  const goals = normalizeGoals(storage.goals, legacyGroups);
  return {
    goals,
    needsMigration: storage.version !== GOALS_STORAGE_VERSION || storage.needsLegacyGroups
  };
}

async function persistGoals(goals: Goal[], emitEvent: boolean): Promise<Goal[]> {
  const plugin = requireGoalPlugin();

  const nowIso = new Date().toISOString();
  const normalizedGoals = normalizeGoals(goals).map((goal, index) => ({
    ...goal,
    members: cloneGoalMembers(goal.members),
    excludedDocumentKeys: goal.excludedDocumentKeys ? [...goal.excludedDocumentKeys] : undefined,
    taskMembers: cloneGoalTaskMembers(goal.taskMembers),
    excludedTaskMembers: cloneGoalTaskMembers(goal.excludedTaskMembers),
    progressEntries: goal.progressEntries ? goal.progressEntries.map(entry => ({ ...entry })) : undefined,
    order: index,
    createdAt: goal.createdAt || nowIso,
    updatedAt: nowIso
  }));
  assertValidGoals(normalizedGoals);

  const payload: GoalStorage = {
    version: GOALS_STORAGE_VERSION,
    goals: normalizedGoals,
    updatedAt: nowIso
  };

  await plugin.saveData(GOALS_STORAGE_KEY, payload);
  goalsCache = cloneGoals(normalizedGoals);
  if (emitEvent) {
    eventBus.emit(Events.GOALS_UPDATED, {
      goals: cloneGoals(normalizedGoals)
    });
  }

  return cloneGoals(normalizedGoals);
}

export function normalizeGoals(input: unknown, legacyGroups: DocumentGroup[] = []): Goal[] {
  if (!Array.isArray(input)) {
    return [];
  }

  const legacyGroupsById = new Map(legacyGroups.map(group => [group.id, group]));

  const knownIds = new Set(input.flatMap(raw => raw && typeof raw === 'object' && typeof (raw as Record<string, unknown>).id === 'string'
    ? [(raw as Record<string, unknown>).id as string]
    : []));
  const normalized = input
    .map(goal => normalizeGoal(goal, legacyGroupsById))
    .filter((goal): goal is Goal => goal !== null)
    .sort(compareGoals)
    .map((goal, index) => ({
      ...goal,
      parentGoalId: goal.parentGoalId && knownIds.has(goal.parentGoalId) && goal.parentGoalId !== goal.id
        ? goal.parentGoalId
        : undefined,
      members: cloneGoalMembers(goal.members),
      taskMembers: cloneGoalTaskMembers(goal.taskMembers),
      progressEntries: goal.progressEntries ? goal.progressEntries.map(entry => ({ ...entry })) : undefined,
      order: index
    }));

  // Keep the hierarchy one level deep. A child of a child is promoted to the
  // root so it remains visible and cannot create recursive rollups.
  const childIds = new Set(normalized.filter(goal => goal.parentGoalId).map(goal => goal.id));
  const oneLevelGoals = normalized.map(goal => ({
    ...goal,
    parentGoalId: goal.parentGoalId && !childIds.has(goal.parentGoalId) ? goal.parentGoalId : undefined
  }));

  // Keep each direct child beside its parent after a reload. The manager uses
  // this order for its compact list view, while progress rollups still use the
  // parentGoalId relation itself.
  const childrenByParent = new Map<string, Goal[]>();
  oneLevelGoals.forEach(goal => {
    if (!goal.parentGoalId) return;
    const children = childrenByParent.get(goal.parentGoalId) || [];
    children.push(goal);
    childrenByParent.set(goal.parentGoalId, children);
  });
  const grouped: Goal[] = [];
  oneLevelGoals.forEach(goal => {
    if (goal.parentGoalId) return;
    grouped.push(goal);
    grouped.push(...(childrenByParent.get(goal.id) || []));
  });
  return grouped.map((goal, index) => ({ ...goal, order: index }));
}

export async function loadGoals(options: { strict?: boolean } = {}): Promise<Goal[]> {
  try {
    let snapshot = await readAndNormalizeGoals(options.strict === true);
    goalsReadFailure = null;

    if (snapshot.needsMigration) {
      snapshot = await enqueueGoalMutation(async () => {
        assertGoalsHealthy();
        const latest = await readAndNormalizeGoals(true);
        if (latest.needsMigration) {
          const migratedGoals = await persistGoals(latest.goals, false);
          return { goals: migratedGoals, needsMigration: false };
        }
        return latest;
      });
    }

    goalsCache = cloneGoals(snapshot.goals);
    return cloneGoals(snapshot.goals);
  } catch (error) {
    // A delayed refresh from the outgoing plugin instance can finish after
    // SiYuan has already disposed that instance. This is cancellation, not a
    // storage failure: do not poison the repository health state or emit an
    // alarming console error during an otherwise successful task move.
    if (isPluginLifecycleEndedError(error)) {
      return goalsCache ? cloneGoals(goalsCache) : [];
    }
    const normalizedError = markGoalReadFailure(error);
    console.error('[Goals] loadGoals: read failed', error);
    if (goalsCache && !options.strict) {
      return cloneGoals(goalsCache);
    }
    throw normalizedError;
  }
}

export async function saveGoals(goals: Goal[], options: { preserveProgress?: boolean } = {}): Promise<void> {
  await enqueueGoalMutation(async () => {
    assertGoalsHealthy();
    try {
      const snapshot = await readAndNormalizeGoals(true);
      const nextGoals = options.preserveProgress ? goals.map(goal => {
        const latest = snapshot.goals.find(item => item.id === goal.id);
        return latest ? { ...goal, progressCurrent: latest.progressCurrent, progressEntries: latest.progressEntries, paused: latest.paused } : goal;
      }) : goals;
      await persistGoals(nextGoals, true);
      goalsReadFailure = null;
    } catch (error) {
      markGoalReadFailure(error);
      console.error('[Goals] saveGoals: failed to persist data', error);
      throw error;
    }
  });
}

export async function upsertGoal(goal: Goal): Promise<Goal[]> {
  return enqueueGoalMutation(async () => {
    assertGoalsHealthy();
    try {
      const snapshot = await readAndNormalizeGoals(true);
      const normalizedGoal = normalizeGoal(goal, new Map());
      if (!normalizedGoal) {
        throw new Error('[Goals] Invalid goal');
      }
      const index = snapshot.goals.findIndex(item => item.id === normalizedGoal.id);
      normalizedGoal.order = index >= 0 ? snapshot.goals[index].order : snapshot.goals.length;
      const nextGoals = index >= 0
        ? snapshot.goals.map((item, itemIndex) => itemIndex === index ? normalizedGoal : item)
        : [...snapshot.goals, normalizedGoal];
      const persisted = await persistGoals(nextGoals, true);
      goalsReadFailure = null;
      return persisted;
    } catch (error) {
      markGoalReadFailure(error);
      console.error('[Goals] upsertGoal: failed to persist data', error);
      throw error;
    }
  });
}

export async function removeGoal(goalId: string): Promise<Goal[]> {
  return enqueueGoalMutation(async () => {
    assertGoalsHealthy();
    try {
      const snapshot = await readAndNormalizeGoals(true);
      const normalizedId = typeof goalId === 'string' ? goalId.trim() : '';
      if (!normalizedId) {
        throw new Error('[Goals] Invalid goal id');
      }
      const persisted = await persistGoals(
        snapshot.goals.filter(goal => goal.id !== normalizedId),
        true
      );
      goalsReadFailure = null;
      return persisted;
    } catch (error) {
      markGoalReadFailure(error);
      console.error('[Goals] removeGoal: failed to persist data', error);
      throw error;
    }
  });
}

export type GoalProgressMutation =
  | { type: 'record'; entry: GoalProgressEntry }
  | { type: 'edit'; entry: GoalProgressEntry }
  | { type: 'remove'; entryId: string }
  | { type: 'pause'; paused: boolean };

/** Read the latest goal inside the storage queue so windows cannot lose increments. */
export async function mutateGoalProgress(goalId: string, mutation: GoalProgressMutation): Promise<Goal[]> {
  return enqueueGoalMutation(async () => {
    const snapshot = await readAndNormalizeGoals(true);
    goalsReadFailure = null;
    const goal = snapshot.goals.find(item => item.id === goalId);
    if (!goal) throw new Error('[Goals] Goal no longer exists');
    if (mutation.type === 'pause') {
      goal.paused = mutation.paused;
    } else {
      if (goal.progressMode !== 'manual') throw new Error('[Goals] Goal does not use manual progress');
      const entries = goal.progressEntries || [];
      const baseValue = Math.max(0, (goal.progressCurrent || 0) - entries.reduce((sum, entry) => sum + entry.value, 0));
      let nextEntries: GoalProgressEntry[];
      if (mutation.type === 'remove') {
        nextEntries = entries.filter(entry => entry.id !== mutation.entryId);
      } else {
        const entry = mutation.entry;
        if (!isGoalProgressDate(entry.date) || !Number.isFinite(entry.value) || entry.value === 0 || !entry.id.trim()) {
          throw new Error('[Goals] Invalid progress entry');
        }
        const existing = entries.some(item => item.id === entry.id);
        if (mutation.type === 'record' && existing) return snapshot.goals;
        if (mutation.type === 'edit' && !existing) throw new Error('[Goals] Entry no longer exists');
        nextEntries = existing ? entries.map(item => item.id === entry.id ? { ...entry } : item) : [...entries, { ...entry }];
      }
      const current = baseValue + nextEntries.reduce((sum, entry) => sum + entry.value, 0);
      if (current < 0) throw new Error('[Goals] Progress cannot be negative');
      goal.progressEntries = nextEntries;
      goal.progressCurrent = Number(current.toFixed(6));
    }
    // Write failures are retryable and do not poison read health.
    return persistGoals(snapshot.goals, true);
  });
}

export async function updateGoalTaskMembership(
  task: GoalTaskSource,
  goalIds: readonly string[]
): Promise<Goal[]> {
  return enqueueGoalMutation(async () => {
    assertGoalsHealthy();
    try {
      const snapshot = await readAndNormalizeGoals(true);
      const nextGoals = setTaskGoalMembership(snapshot.goals, task, goalIds);
      const persisted = await persistGoals(nextGoals, true);
      goalsReadFailure = null;
      return persisted;
    } catch (error) {
      markGoalReadFailure(error);
      console.error('[Goals] updateGoalTaskMembership: failed to persist data', error);
      throw error;
    }
  });
}
