/**
 * Copyright (c) 2023 frostime. All rights reserved.
 * https://github.com/frostime/sy-plugin-template-vite
 *
 * See API Document in [API.md](https://github.com/siyuan-note/siyuan/blob/master/API.md)
 * API 譁・｡｣隗・[API_zh_CN.md](https://github.com/siyuan-note/siyuan/blob/master/API_zh_CN.md)
 */

import {
  fetchPost,
  getFrontend,
  getAllEditor,
  IWebSocketData,
  openMobileFileById,
  openTab,
  type TProtyleAction
} from "siyuan";
import { eventBus, Events } from "@/utils/eventBus";
import {
  markTaskStructureChangePending,
  publishTaskChange,
  publishTaskStructureChange
} from "@/utils/taskChangeCoordinator";
import { applyTaskAttributeMutation } from "@/utils/taskMutationService";
import { normalizeNotebookIds } from "@/utils/notebookIds";
import {
  normalizeTaskReminderCustomTime,
  normalizeTaskReminderType,
  type TaskReminderType
} from "@/utils/taskReminder";
import { formatTaskTitleHtml } from "@/utils/taskTitleFormat";
import { escapeSqlLiteral } from "@/utils/sql";
import { usePlugin } from "@/main";
import { translate } from "@/composables/useI18n";
import { enqueueStorageMutation } from "@/storageMutationCoordinator";
import {
  isMissingPluginStorageValue,
  isPluginLifecycleEndedError,
  invalidatePluginStorageReadCache,
  readPluginStorageData,
  updatePluginStorageReadCache
} from "@/utils/pluginStorage";
import { getAutomaticScheduledTaskStatus } from "@/utils/taskStatusAutomation";
import {
  isClosedTaskStatus,
  isCompletedTaskStatus,
  isKnownTaskStatus,
  normalizeSiyuanTaskMarker,
  taskMarkerToStatus,
  taskStatusToSiyuanTaskMarker
} from "@/utils/taskStatus";
import { formatDate as formatLocalDate } from "@/composables/useDateUtils";
import { awardTaskCompletion } from "@/rewardRepository";
import {
  attachRepeatMetadataToTasks,
  loadRepeatSeries,
  materializeRepeatTasks,
  setTaskRepeatSeries,
  getTaskRepeatFrequency,
  setRepeatInstanceStatus,
  type RepeatFrequency,
  type RepeatRuleInput,
  type RepeatMaterializeOptions,
  type RepeatSeries
} from "@/repeatRepository";
import {
  extractDocumentIconFromBlockRow,
  extractDocumentIconFromDom,
  getDefaultDocumentIconValue,
  normalizeDocumentIconValue
} from "@/utils/documentIcon";
import {
  inferTaskDateFromText as inferLocalizedTaskDateFromText,
  inferTaskDateRangeFromText,
  type InferredTaskDateRange,
  type TaskDateKeywordConfig
} from "@/utils/taskDateParser";
import {
  buildTaskTagAttrs,
  buildTaskTagState,
  parseTaskTagIdsAttribute
} from "@/utils/taskTags";
import {
  getKernelTaskIndex,
  getKernelTaskRowsByBlockIds,
  getKernelTaskRowsByDateRange,
  getKernelTaskStats,
  getKernelBlockDOMBatch,
  isKernelRpcUnavailable
} from "@/kernelRpc";

export class SiyuanApiError extends Error {
  readonly code: number;
  readonly msg: string;
  readonly url: string;

  constructor(url: string, code: number, msg: string) {
    const normalizedMessage = typeof msg === 'string' ? msg : '';
    const detail = normalizedMessage.trim() || 'Unknown SiYuan API error';
    super(`SiYuan API request failed (${code}) at ${url}: ${detail}`);
    this.name = 'SiyuanApiError';
    this.code = code;
    this.msg = normalizedMessage;
    this.url = url;
  }
}

async function request<T = any>(url: string, data: any): Promise<T> {
  const response = await postRequest(url, data);
  if (response.code !== 0) {
    throw new SiyuanApiError(url, response.code, response.msg);
  }
  return response.data as T;
}

function postRequest(url: string, data: any): Promise<IWebSocketData> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const resolveOnce = (response: IWebSocketData) => {
      if (settled) return;
      settled = true;
      resolve(response);
    };
    const rejectOnce = (response: IWebSocketData) => {
      if (settled) return;
      settled = true;
      reject(new SiyuanApiError(url, response?.code ?? -1, response?.msg ?? 'Request failed'));
    };
    fetchPost(url, data, resolveOnce, undefined, rejectOnce);
  });
}

async function closeOpenMobileKanbanDialogIfNeeded(): Promise<void> {
  if (typeof document === "undefined") {
    return;
  }

  let dialog = document.querySelector(".pinch-mobile-kanban-dialog.b3-dialog--open") as HTMLElement | null;
  if (!dialog) {
    return;
  }

  eventBus.emit(Events.MOBILE_KANBAN_DIALOG_CLOSE_REQUEST);

  for (let attempt = 0; attempt < 8; attempt += 1) {
    dialog = document.querySelector(".pinch-mobile-kanban-dialog.b3-dialog--open") as HTMLElement | null;
    if (!dialog) {
      return;
    }
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, 16);
    });
  }

  dialog = document.querySelector(".pinch-mobile-kanban-dialog.b3-dialog--open") as HTMLElement | null;
  if (!dialog) {
    return;
  }

  const closeButton = (
    dialog.querySelector(".pinch-mobile-kanban-dialog-close-button")
    || dialog.querySelector(".b3-dialog__close")
  ) as HTMLButtonElement | null;

  if (!closeButton) {
    return;
  }

  closeButton.click();

  for (let attempt = 0; attempt < 8; attempt += 1) {
    if (!dialog.isConnected || !dialog.classList.contains("b3-dialog--open")) {
      return;
    }
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, 16);
    });
  }
}

export async function openBlockById(
  blockId: string,
  options: { focus?: boolean; position?: "right" | "bottom" } = {}
): Promise<boolean> {
  const normalizedId = typeof blockId === "string" ? blockId.trim() : "";
  if (!normalizedId) return false;

  const plugin = usePlugin();
  if (!plugin) {
    console.error("[TaskAPI Error] openBlockById: plugin is not initialized");
    return false;
  }

  const action: TProtyleAction[] = options.focus
    ? ["cb-get-focus"]
    : ["cb-get-hl", "cb-get-context"];

  try {
    const frontend = getFrontend();
    const isMobile = frontend === "mobile" || frontend === "browser-mobile";

    if (isMobile) {
      await closeOpenMobileKanbanDialogIfNeeded();
      openMobileFileById(plugin.app, normalizedId, action);
      return true;
    }

    await openTab({
      app: plugin.app,
      doc: {
        id: normalizedId,
        action
      },
      position: options.position
    });
    return true;
  } catch (error) {
    console.error("[TaskAPI Error] openBlockById: failed to open block", error);
    return false;
  }
}

// **************************************** Noteboook ****************************************

const NOTEBOOK_LIST_CACHE_TTL_MS = 5_000;
let notebookListCache: { data: IReslsNotebooks; expiresAt: number } | null = null;
let notebookListInFlight: Promise<IReslsNotebooks> | null = null;
let notebookListCacheGeneration = 0;

function cloneNotebookList(result: IReslsNotebooks): IReslsNotebooks {
  return {
    ...result,
    notebooks: Array.isArray(result?.notebooks)
      ? result.notebooks.map(notebook => ({ ...notebook }))
      : []
  };
}

/** Drop the short shared notebook-list snapshot after a notebook mutation. */
export function invalidateNotebookListCache(): void {
  notebookListCacheGeneration += 1;
  notebookListCache = null;
  notebookListInFlight = null;
}

export async function lsNotebooks(): Promise<IReslsNotebooks> {
  const now = Date.now();
  if (notebookListCache && notebookListCache.expiresAt > now) {
    return cloneNotebookList(notebookListCache.data);
  }
  if (notebookListInFlight) {
    return notebookListInFlight.then(cloneNotebookList);
  }

  const generation = notebookListCacheGeneration;
  const requestPromise = request<IReslsNotebooks>('/api/notebook/lsNotebooks', '').then((result) => {
    const normalized = cloneNotebookList(result);
    if (generation === notebookListCacheGeneration) {
      notebookListCache = {
        data: normalized,
        expiresAt: Date.now() + NOTEBOOK_LIST_CACHE_TTL_MS
      };
    }
    return normalized;
  });
  notebookListInFlight = requestPromise;

  try {
    return cloneNotebookList(await requestPromise);
  } finally {
    if (notebookListInFlight === requestPromise) {
      notebookListInFlight = null;
    }
  }
}

export async function openNotebook(notebook: NotebookId) {
  let url = "/api/notebook/openNotebook";
  const result = await request(url, { notebook: notebook });
  invalidateNotebookListCache();
  return result;
}

export async function closeNotebook(notebook: NotebookId) {
  let url = "/api/notebook/closeNotebook";
  const result = await request(url, { notebook: notebook });
  invalidateNotebookListCache();
  return result;
}

export async function renameNotebook(notebook: NotebookId, name: string) {
  let url = "/api/notebook/renameNotebook";
  const result = await request(url, { notebook: notebook, name: name });
  invalidateNotebookListCache();
  return result;
}

export async function createNotebook(name: string): Promise<Notebook> {
  let url = "/api/notebook/createNotebook";
  const result = await request<Notebook>(url, { name: name });
  invalidateNotebookListCache();
  return result;
}

export async function removeNotebook(notebook: NotebookId) {
  let url = "/api/notebook/removeNotebook";
  const result = await request(url, { notebook: notebook });
  invalidateNotebookListCache();
  return result;
}

export async function getNotebookConf(
  notebook: NotebookId
): Promise<IResGetNotebookConf> {
  let data = { notebook: notebook };
  let url = "/api/notebook/getNotebookConf";
  return request(url, data);
}

export async function setNotebookConf(
  notebook: NotebookId,
  conf: NotebookConf
): Promise<NotebookConf> {
  let data = { notebook: notebook, conf: conf };
  let url = "/api/notebook/setNotebookConf";
  const result = await request<NotebookConf>(url, data);
  invalidateNotebookListCache();
  return result;
}

// **************************************** File Tree ****************************************
export async function createDocWithMd(
  notebook: NotebookId,
  path: string,
  markdown: string
): Promise<DocumentId> {
  let data = {
    notebook: notebook,
    path: path,
    markdown: markdown,
  };
  let url = "/api/filetree/createDocWithMd";
  return request(url, data);
}

export async function createDailyNote(notebook: NotebookId): Promise<DocumentId | { id?: string; rootId?: string; path?: string; hPath?: string } | null> {
  let url = "/api/filetree/createDailyNote";
  return request(url, { notebook, app: "SiYuan" });
}

export async function renameDoc(
  notebook: NotebookId,
  path: string,
  title: string
): Promise<DocumentId> {
  let data = {
    doc: notebook,
    path: path,
    title: title,
  };
  let url = "/api/filetree/renameDoc";
  return request(url, data);
}

export async function removeDoc(notebook: NotebookId, path: string) {
  let data = {
    notebook: notebook,
    path: path,
  };
  let url = "/api/filetree/removeDoc";
  return request(url, data);
}

export async function moveDocs(
  fromPaths: string[],
  toNotebook: NotebookId,
  toPath: string
) {
  let data = {
    fromPaths: fromPaths,
    toNotebook: toNotebook,
    toPath: toPath,
  };
  let url = "/api/filetree/moveDocs";
  return request(url, data);
}

export async function getHPathByPath(
  notebook: NotebookId,
  path: string
): Promise<string> {
  let data = {
    notebook: notebook,
    path: path,
  };
  let url = "/api/filetree/getHPathByPath";
  return request(url, data);
}

export async function getHPathByID(id: BlockId): Promise<string> {
  let data = {
    id: id,
  };
  let url = "/api/filetree/getHPathByID";
  return request(url, data);
}

export async function getPathByID(id: BlockId): Promise<{ notebook?: string; path?: string } | null> {
  let data = {
    id: id,
  };
  let url = "/api/filetree/getPathByID";
  return request(url, data);
}

export async function getIDsByHPath(
  notebook: NotebookId,
  path: string
): Promise<BlockId[]> {
  let data = {
    notebook: notebook,
    path: path,
  };
  let url = "/api/filetree/getIDsByHPath";
  return request(url, data);
}

export async function listDocsByPath(
  notebook: NotebookId,
  path: string,
  sort = 0,
  maxListCount = 0
): Promise<unknown> {
  return request('/api/filetree/listDocsByPath', { notebook, path, sort, maxListCount });
}

// **************************************** Asset Files ****************************************

export async function upload(
  assetsDirPath: string,
  files: any[]
): Promise<IResUpload> {
  let form = new FormData();
  form.append("assetsDirPath", assetsDirPath);
  for (let file of files) {
    form.append("file[]", file);
  }
  let url = "/api/asset/upload";
  return request(url, form);
}

// **************************************** Block ****************************************
type DataType = "markdown" | "dom";
export async function insertBlock(
  dataType: DataType,
  data: string,
  nextID?: BlockId,
  previousID?: BlockId,
  parentID?: BlockId
): Promise<IResdoOperations[]> {
  let payload = {
    dataType: dataType,
    data: data,
    nextID: nextID,
    previousID: previousID,
    parentID: parentID,
  };
  let url = "/api/block/insertBlock";
  const result = await request<IResdoOperations[]>(url, payload);
  invalidateBlockDOMCache();
  return result;
}

export async function prependBlock(
  dataType: DataType,
  data: string,
  parentID: BlockId | DocumentId
): Promise<IResdoOperations[]> {
  let payload = {
    dataType: dataType,
    data: data,
    parentID: parentID,
  };
  let url = "/api/block/prependBlock";
  const result = await request<IResdoOperations[]>(url, payload);
  invalidateBlockDOMCache();
  return result;
}

export async function appendBlock(
  dataType: DataType,
  data: string,
  parentID: BlockId | DocumentId
): Promise<IResdoOperations[]> {
  let payload = {
    dataType: dataType,
    data: data,
    parentID: parentID,
  };
  let url = "/api/block/appendBlock";
  const result = await request<IResdoOperations[]>(url, payload);
  invalidateBlockDOMCache();
  return result;
}

function refreshOpenDocumentIfVisible(rootId: string): void {
  if (!rootId) return;
  for (const editor of getAllEditor()) {
    const editorRootId = editor?.protyle?.block?.rootID || editor?.protyle?.block?.id || '';
    if (editorRootId === rootId) {
      editor.reload(false);
    }
  }
}

export async function updateBlock(
  dataType: DataType,
  data: string,
  id: BlockId
): Promise<IResdoOperations[]> {
  let payload = {
    dataType: dataType,
    data: data,
    id: id,
  };
  let url = "/api/block/updateBlock";
  const result = await request<IResdoOperations[]>(url, payload);
  invalidateBlockDOMCache();
  return result;
}

export async function deleteBlock(id: BlockId): Promise<IResdoOperations[]> {
  let data = {
    id: id,
  };
  let url = "/api/block/deleteBlock";
  const result = await request<IResdoOperations[]>(url, data);
  invalidateBlockDOMCache();
  return result;
}

export async function moveBlock(
  id: BlockId,
  previousID?: PreviousID,
  parentID?: ParentID
): Promise<IResdoOperations[]> {
  let data = {
    id: id,
    previousID: previousID,
    parentID: parentID,
  };
  let url = "/api/block/moveBlock";
  const result = await request<IResdoOperations[]>(url, data);
  invalidateBlockDOMCache();
  return result;
}

export async function getBlockKramdown(
  id: BlockId
): Promise<IResGetBlockKramdown> {
  let data = {
    id: id,
  };
  let url = "/api/block/getBlockKramdown";
  return request(url, data);
}

export async function getChildBlocks(
  id: BlockId
): Promise<IResGetChildBlock[]> {
  let data = {
    id: id,
  };
  let url = "/api/block/getChildBlocks";
  return request(url, data);
}

export async function transferBlockRef(
  fromID: BlockId,
  toID: BlockId,
  refIDs: BlockId[]
) {
  let data = {
    fromID: fromID,
    toID: toID,
    refIDs: refIDs,
  };
  let url = "/api/block/transferBlockRef";
  const result = await request(url, data);
  invalidateBlockDOMCache();
  return result;
}

export async function updateTaskListItemMarker(
  id: BlockId,
  marker: string
): Promise<IResdoOperations[]> {
  const normalizedMarker = normalizeSiyuanTaskMarker(marker);
  // Keep the endpoint payload compatible with both old and new Siyuan
  // kernels. Unknown markers retain the previous checked-marker behaviour.
  const nativeMarker = normalizedMarker === '/' || normalizedMarker === '-'
    ? normalizedMarker
    : (normalizedMarker === ' ' ? ' ' : 'x');
  const data = {
    id,
    marker: nativeMarker
  };
  const url = "/api/block/updateTaskListItemMarker";
  const result = await request<unknown>(url, data);
  invalidateBlockDOMCache();
  publishTaskChange([id]);
  return Array.isArray(result) ? result as IResdoOperations[] : [];
}

// **************************************** Attributes ****************************************
export async function setBlockAttrs(
  id: BlockId,
  attrs: { [key: string]: string }
) {
  let data = {
    id: id,
    attrs: attrs,
  };
  let url = "/api/attr/setBlockAttrs";
  const result = await request(url, data);
  invalidateBlockDOMCache();
  applyTaskAttributeMutation(id, attrs);
  return result;
}

export async function getBlockAttrs(
  id: BlockId
): Promise<{ [key: string]: string }> {
  const normalizedId = normalizeBlockAttrsId(id);
  if (!normalizedId) {
    return request('/api/attr/getBlockAttrs', { id });
  }

  const now = Date.now();
  const cached = getCachedBlockAttrs(normalizedId, now);
  if (cached) {
    return cloneBlockAttrs(cached);
  }

  const inFlight = blockAttrsInFlight.get(normalizedId);
  if (inFlight) {
    return inFlight.then(cloneBlockAttrs);
  }

  const generation = blockAttrsCacheGeneration;
  const requestPromise = request<{ [key: string]: string }>('/api/attr/getBlockAttrs', {
    id: normalizedId,
  }).then((attrs) => {
    const normalizedAttrs = cloneBlockAttrs(attrs);
    if (generation === blockAttrsCacheGeneration) {
      cacheBlockAttrs(normalizedId, normalizedAttrs);
    }
    return normalizedAttrs;
  });

  blockAttrsInFlight.set(normalizedId, requestPromise);
  void requestPromise.then(
    () => {
      if (blockAttrsInFlight.get(normalizedId) === requestPromise) {
        blockAttrsInFlight.delete(normalizedId);
      }
    },
    () => {
      if (blockAttrsInFlight.get(normalizedId) === requestPromise) {
        blockAttrsInFlight.delete(normalizedId);
      }
    }
  );

  return requestPromise.then(cloneBlockAttrs);
}

// **************************************** SQL ****************************************

/**
 * SiYuan serializes SQL work internally. Letting every mounted Pinch surface
 * open its own SQL request only builds up browser connections while the kernel
 * is already busy. Keep one shared lane and merge identical pending queries.
 */
const MAX_CONCURRENT_SQL_REQUESTS = 1;
let activeSqlRequestCount = 0;
const queuedSqlRequests: Array<() => void> = [];
const pendingSqlRequests = new Map<string, Promise<any[]>>();

function startQueuedSqlRequests(): void {
  while (activeSqlRequestCount < MAX_CONCURRENT_SQL_REQUESTS && queuedSqlRequests.length > 0) {
    queuedSqlRequests.shift()?.();
  }
}

function enqueueSqlRequest<T>(operation: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      activeSqlRequestCount += 1;
      void Promise.resolve()
        .then(operation)
        .then(resolve, reject)
        .finally(() => {
          activeSqlRequestCount -= 1;
          startQueuedSqlRequests();
        });
    };

    if (activeSqlRequestCount < MAX_CONCURRENT_SQL_REQUESTS) {
      run();
      return;
    }

    queuedSqlRequests.push(run);
  });
}

export function sql(statement: string): Promise<any[]> {
  const existingRequest = pendingSqlRequests.get(statement);
  if (existingRequest) {
    return existingRequest;
  }

  const requestPromise = enqueueSqlRequest(() => request<any[]>("/api/query/sql", { stmt: statement }));
  pendingSqlRequests.set(statement, requestPromise);
  void requestPromise.then(
    () => {
      if (pendingSqlRequests.get(statement) === requestPromise) {
        pendingSqlRequests.delete(statement);
      }
    },
    () => {
      if (pendingSqlRequests.get(statement) === requestPromise) {
        pendingSqlRequests.delete(statement);
      }
    }
  );
  return requestPromise;
}

export async function getBlockByID(blockId: string): Promise<Block> {
  let sqlScript = `select * from blocks where id ='${blockId}'`;
  let data = await sql(sqlScript);
  return data[0];
}

// **************************************** Template ****************************************

export async function render(
  id: DocumentId,
  path: string
): Promise<IResGetTemplates> {
  let data = {
    id: id,
    path: path,
  };
  let url = "/api/template/render";
  return request(url, data);
}

export async function renderSprig(template: string): Promise<string> {
  let url = "/api/template/renderSprig";
  return request(url, { template: template });
}

// **************************************** File ****************************************

export async function getFile(path: string): Promise<any> {
  let data = {
    path: path,
  };
  let url = "/api/file/getFile";
  try {
    let file = await postRequest(url, data);
    return file;
  } catch (error_msg) {
    return null;
  }
}

function getCurrentPluginAppId(): string | null {
  const appId = usePlugin()?.app?.appId;
  return typeof appId === 'string' && appId.length > 0 ? appId : null;
}

export async function putFile(path: string, isDir: boolean, file: any) {
    let form = new FormData();
    form.append('path', path);
    form.append('isDir', isDir.toString());
    // Copyright (c) 2023, terwer.
    // https://github.com/terwer/siyuan-plugin-importer/blob/v1.4.1/src/api/kernel-api.ts
    form.append('modTime', Math.floor(Date.now() / 1000).toString());
    form.append('file', file);
    const appId = getCurrentPluginAppId();
    if (appId) {
      form.append('app', appId);
    }
    let url = '/api/file/putFile';
    return request(url, form);
}

export async function removeFile(path: string) {
  const appId = getCurrentPluginAppId();
  let data = {
    path: path,
    ...(appId ? { app: appId } : {}),
  };
  let url = "/api/file/removeFile";
  return request(url, data);
}

export async function readDir(path: string): Promise<IResReadDir> {
  let data = {
    path: path,
  };
  let url = "/api/file/readDir";
  return request(url, data);
}

// **************************************** Export ****************************************

export async function exportMdContent(
  id: DocumentId
): Promise<IResExportMdContent> {
  let data = {
    id: id,
  };
  let url = "/api/export/exportMdContent";
  return request(url, data);
}

export async function exportResources(
  paths: string[],
  name: string
): Promise<IResExportResources> {
  let data = {
    paths: paths,
    name: name,
  };
  let url = "/api/export/exportResources";
  return request(url, data);
}

// **************************************** Convert ****************************************

export type PandocArgs = string;
export async function pandoc(args: PandocArgs[]) {
  let data = {
    args: args,
  };
  let url = "/api/convert/pandoc";
  return request(url, data);
}

// **************************************** Notification ****************************************

// /api/notification/pushMsg
// {
//     "msg": "test",
//     "timeout": 7000
//   }
export async function pushMsg(msg: string, timeout: number = 7000) {
  let payload = {
    msg: msg,
    timeout: timeout,
  };
  let url = "/api/notification/pushMsg";
  return request(url, payload);
}

export async function pushErrMsg(msg: string, timeout: number = 7000) {
  let payload = {
    msg: msg,
    timeout: timeout,
  };
  let url = "/api/notification/pushErrMsg";
  return request(url, payload);
}

// **************************************** Network ****************************************
export async function forwardProxy(
  url: string,
  method: string = "GET",
  payload: any = {},
  headers: any[] = [],
  timeout: number = 7000,
  contentType: string = "text/html"
): Promise<IResForwardProxy> {
  let data = {
    url: url,
    method: method,
    timeout: timeout,
    contentType: contentType,
    headers: headers,
    payload: payload,
  };
  let url1 = "/api/network/forwardProxy";
  return request(url1, data);
}

// **************************************** System ****************************************

export async function bootProgress(): Promise<IResBootProgress> {
  return request("/api/system/bootProgress", {});
}

export async function version(): Promise<string> {
  return request("/api/system/version", {});
}

export async function currentTime(): Promise<number> {
  return request("/api/system/currentTime", {});
}

// 获取系统 emoji 配置
export async function getEmojiConf(): Promise<any> {
  let url = "/api/system/getEmojiConf";
  return request(url, {});
}

const HABITS_STORAGE_KEY = 'Pinch-habit.json';
const MOOD_STORAGE_KEY = 'Pinch-mood.json';
const FOCUS_TIMER_STORAGE_KEY = 'Pinch-focus-timer.json';
const storageHealthFailures = new Map<string, Error>();

function requireStoragePlugin(errorMessage: string): NonNullable<ReturnType<typeof usePlugin>> {
  const plugin = usePlugin();
  if (!plugin) {
    throw new Error(errorMessage);
  }
  return plugin;
}

function asStorageError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function markStorageHealthFailure(storageKey: string, error: unknown): void {
  // A cached success must not count as a successful recovery after a strict
  // storage read failed.
  invalidatePluginStorageReadCache([storageKey]);
  if (!storageHealthFailures.has(storageKey)) {
    storageHealthFailures.set(storageKey, asStorageError(error));
  }
}

function clearStorageHealthFailure(storageKey: string): void {
  storageHealthFailures.delete(storageKey);
}

function assertStorageHealthy(storageKey: string): void {
  const failure = storageHealthFailures.get(storageKey);
  if (failure) {
    throw new Error(
      `Cannot mutate ${storageKey} until a successful reload; last read failed: ${failure.message}`
    );
  }
}

function enqueueHealthyStorageMutation<T>(
  storageKey: string,
  mutation: () => Promise<T>
): Promise<T> {
  return enqueueStorageMutation(storageKey, async () => {
    assertStorageHealthy(storageKey);
    try {
      const result = await mutation();
      clearStorageHealthFailure(storageKey);
      return result;
    } catch (error) {
      markStorageHealthFailure(storageKey, error);
      throw error;
    }
  });
}

// **************************************** Habit Tracker ****************************************

export interface Habit {
  id: string;
  name: string;
  emoji?: string;
  emojiColorIndex?: number;
  difficulty: HabitDifficulty;
  frequency: 'daily' | 'weekly' | 'custom' | 'weekly1' | 'weekly2' | 'weekly3' | 'weekly4' | 'weekly5' | 'weekly6';
  customSchedule?: HabitCustomSchedule;
  completionMode?: HabitCompletionMode;
  timesPerDay?: number;
  completedToday: boolean;
  currentStreak: number;
  totalCompletions: number;
  calendar: HabitCalendarDay[];
  createdAt: string;
  /** 用户手动调整后的卡片顺序，数值越小越靠前。 */
  sortOrder?: number;
  currentWeekOffset?: number;
  statsViewMode?: 'month';
  statsMonthOffset?: number;
  usePomodoro?: boolean;
  pomodoroDuration?: number;
  pomodoroTimer?: number;
  pomodoroRemaining?: number;
  pomodoroState?: 'work' | 'shortBreak' | 'longBreak';
  isPaused?: boolean;
  isPomodoroPaused?: boolean;
  /** Shared taxonomy IDs. The first entry is the habit's primary tag. */
  tagIds?: string[];
  primaryTagId?: string;
}

export type HabitDifficulty = 'easy' | 'medium' | 'hard';
export type HabitCompletionMode = 'fixed' | 'atLeast';
export type HabitCustomScheduleType = 'week' | 'month' | 'year';
export type HabitCustomScheduleCalendar = 'solar' | 'lunar';

export interface HabitCustomSchedule {
  type: HabitCustomScheduleType;
  calendar?: HabitCustomScheduleCalendar;
  weekDays?: number[];
  monthDays?: number[];
  yearDays?: string[];
}

export interface HabitCalendarDay {
  date: string;
  completed: boolean;
  targetCount?: number;
  completedCount?: number;
  timestamp?: number;
  checkinTimestamps?: number[];
  note?: string;
}

const HABIT_FREQUENCIES: Habit['frequency'][] = [
  'daily',
  'weekly',
  'custom',
  'weekly1',
  'weekly2',
  'weekly3',
  'weekly4',
  'weekly5',
  'weekly6'
];

function normalizeHabitFrequency(frequency: unknown): Habit['frequency'] {
  if (typeof frequency === 'string' && HABIT_FREQUENCIES.includes(frequency as Habit['frequency'])) {
    return frequency as Habit['frequency'];
  }
  return 'daily';
}

function normalizeHabitDifficulty(difficulty: unknown): HabitDifficulty {
  if (difficulty === 'easy' || difficulty === 'medium' || difficulty === 'hard') {
    return difficulty;
  }
  return 'easy';
}

function normalizeHabitCompletionMode(completionMode: unknown): HabitCompletionMode {
  return completionMode === 'atLeast' ? 'atLeast' : 'fixed';
}

function normalizeHabitEmojiColorIndex(value: unknown): number | undefined {
  const index = Math.round(Number(value));
  return Number.isFinite(index) && index >= 1 && index <= 10 ? index : undefined;
}

function normalizeHabitCustomScheduleCalendar(calendar: unknown): HabitCustomScheduleCalendar {
  return calendar === 'lunar' ? 'lunar' : 'solar';
}

function normalizeNumberList(value: unknown, min: number, max: number): number[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(
    value
      .map(item => Math.round(Number(item)))
      .filter(item => Number.isFinite(item) && item >= min && item <= max)
  )).sort((a, b) => a - b);
}

function normalizeYearDayList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(
    value
      .map(item => (typeof item === 'string' ? item.trim() : ''))
      .filter(item => /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(item))
  )).sort();
}

function normalizeHabitCustomSchedule(schedule: unknown): HabitCustomSchedule | undefined {
  if (!schedule || typeof schedule !== 'object') return undefined;
  const raw = schedule as Partial<HabitCustomSchedule>;
  const type: HabitCustomScheduleType =
    raw.type === 'month' || raw.type === 'year' || raw.type === 'week' ? raw.type : 'week';

  return {
    type,
    calendar: normalizeHabitCustomScheduleCalendar(raw.calendar),
    weekDays: normalizeNumberList(raw.weekDays, 0, 6),
    monthDays: normalizeNumberList(raw.monthDays, 1, 31),
    yearDays: normalizeYearDayList(raw.yearDays)
  };
}

function normalizeHabit(raw: unknown, todayStr: string): Habit | null {
  if (!raw || typeof raw !== 'object') return null;

  const habit = raw as Partial<Habit> & Record<string, unknown>;
  // Legacy note-document bindings are intentionally ignored. Existing documents
  // are left untouched; future habit saves no longer retain the binding metadata.
  const normalizedSource = { ...habit };
  delete normalizedSource.noteDocId;
  const calendar = normalizeHabitCalendar(habit.calendar);
  const todayRecord = calendar.find(day => day.date === todayStr);

  return {
    ...(normalizedSource as Habit),
    id: typeof habit.id === 'string' ? habit.id : `habit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    name: typeof habit.name === 'string' ? habit.name : '',
    emoji: typeof habit.emoji === 'string' ? habit.emoji : undefined,
    emojiColorIndex: normalizeHabitEmojiColorIndex(habit.emojiColorIndex),
    difficulty: normalizeHabitDifficulty(habit.difficulty),
    frequency: normalizeHabitFrequency(habit.frequency),
    customSchedule: normalizeHabitCustomSchedule(habit.customSchedule),
    completionMode: normalizeHabitCompletionMode(habit.completionMode),
    ...(Array.isArray(habit.tagIds) ? (() => {
      const tagIds = normalizeTagIds(habit.tagIds);
      const requestedPrimary = normalizeTagId(habit.primaryTagId);
      return {
        tagIds,
        ...(tagIds.length > 0 ? { primaryTagId: tagIds.includes(requestedPrimary) ? requestedPrimary : tagIds[0] } : {})
      };
    })() : {}),
    calendar,
    completedToday: todayRecord ? Boolean(todayRecord.completed) : false,
    currentStreak:
      typeof habit.currentStreak === 'number' && Number.isFinite(habit.currentStreak)
        ? habit.currentStreak
        : 0,
    totalCompletions:
      typeof habit.totalCompletions === 'number' && Number.isFinite(habit.totalCompletions)
        ? habit.totalCompletions
        : calendar.filter(day => day.completed).length,
    createdAt: typeof habit.createdAt === 'string' ? habit.createdAt : new Date().toISOString()
  };
}

function normalizeHabitCalendar(calendar: unknown): HabitCalendarDay[] {
  if (!Array.isArray(calendar)) return [];

  const normalized: HabitCalendarDay[] = [];
  for (const item of calendar) {
    if (!item || typeof item !== 'object') continue;

    const day = item as Partial<HabitCalendarDay>;
    if (typeof day.date !== 'string' || !day.date) continue;

    const normalizedDay: HabitCalendarDay = {
      date: day.date,
      completed: Boolean(day.completed)
    };

    if (typeof day.targetCount === 'number' && Number.isFinite(day.targetCount)) {
      normalizedDay.targetCount = day.targetCount;
    }
    if (typeof day.completedCount === 'number' && Number.isFinite(day.completedCount)) {
      normalizedDay.completedCount = day.completedCount;
    }
    if (typeof day.timestamp === 'number' && Number.isFinite(day.timestamp)) {
      normalizedDay.timestamp = day.timestamp;
    }
    if (Array.isArray(day.checkinTimestamps)) {
      const checkinTimestamps = day.checkinTimestamps
        .map(timestamp => Number(timestamp))
        .filter(timestamp => Number.isFinite(timestamp) && timestamp > 0);
      if (checkinTimestamps.length > 0) {
        const completedCount = Math.max(0, Math.round(Number(normalizedDay.completedCount) || 0));
        normalizedDay.checkinTimestamps = completedCount > 0
          ? checkinTimestamps.slice(0, completedCount)
          : checkinTimestamps;
        if (!normalizedDay.timestamp) {
          normalizedDay.timestamp = normalizedDay.checkinTimestamps[0];
        }
      }
    }
    if (typeof day.note === 'string' && day.note.trim().length > 0) {
      normalizedDay.note = day.note.trim();
    }

    normalized.push(normalizedDay);
  }

  return normalized;
}

function normalizeHabits(rawHabits: unknown): Habit[] {
  if (!Array.isArray(rawHabits)) {
    throw new Error('[Habits] Invalid data format, expected an array');
  }

  const todayStr = formatLocalDate(new Date());
  return rawHabits
    .map(raw => normalizeHabit(raw, todayStr))
    .filter((habit): habit is Habit => habit !== null);
}

function assertValidStoredHabits(rawHabits: unknown): asserts rawHabits is unknown[] {
  if (!Array.isArray(rawHabits)) {
    throw new Error('[Habits] Invalid data format, expected an array');
  }

  rawHabits.forEach((rawHabit, habitIndex) => {
    if (!rawHabit || typeof rawHabit !== 'object' || Array.isArray(rawHabit)) {
      throw new Error(`[Habits] Invalid habit entry at index ${habitIndex}`);
    }

    const habit = rawHabit as Partial<Habit>;
    if (
      typeof habit.id !== 'string'
      || !habit.id.trim()
      || typeof habit.name !== 'string'
      || !habit.name.trim()
    ) {
      throw new Error(`[Habits] Invalid habit entry at index ${habitIndex}`);
    }

    const calendar = habit.calendar;
    if (!Array.isArray(calendar)) {
      throw new Error(`[Habits] Invalid calendar for habit at index ${habitIndex}`);
    }
    calendar.forEach((day, dayIndex) => {
      if (!day || typeof day !== 'object' || typeof day.date !== 'string' || !day.date) {
        throw new Error(`[Habits] Invalid calendar entry at index ${habitIndex}:${dayIndex}`);
      }
    });
  });
}

async function loadHabitsFromStorage(strict: boolean): Promise<Habit[]> {
  const plugin = requireStoragePlugin(
    translate('api.errors.pluginNotInitialized', 'Plugin is not initialized')
  );
  return readPluginStorageData(
    HABITS_STORAGE_KEY,
    async () => {
      const data = await plugin.loadData(HABITS_STORAGE_KEY);
      if (isMissingPluginStorageValue(data)) {
        return [];
      }

      const parsed: unknown = typeof data === 'string' ? JSON.parse(data) : data;
      if (strict) {
        assertValidStoredHabits(parsed);
      }
      return normalizeHabits(parsed);
    },
    { force: strict }
  );
}

async function writeHabits(habits: Habit[]): Promise<void> {
  const plugin = requireStoragePlugin(
    translate('api.errors.pluginNotInitialized', 'Plugin is not initialized')
  );
  const normalized = normalizeHabits(Array.isArray(habits) ? habits : []);
  await plugin.saveData(HABITS_STORAGE_KEY, normalized);
  updatePluginStorageReadCache(HABITS_STORAGE_KEY, normalized);
}

// 获取习惯数据
export async function getHabits(options: { strict?: boolean } = {}): Promise<Habit[]> {
  try {
    const habits = await loadHabitsFromStorage(options.strict === true);
    clearStorageHealthFailure(HABITS_STORAGE_KEY);
    return habits;
  } catch (error) {
    markStorageHealthFailure(HABITS_STORAGE_KEY, error);
    console.error('Error reading habits:', error);
    if (options.strict) throw error;
    return [];
  }
}

// 保存习惯数据
export async function saveHabits(habits: Habit[]): Promise<void> {
  try {
    await enqueueHealthyStorageMutation(HABITS_STORAGE_KEY, async () => {
      await loadHabitsFromStorage(true);
      await writeHabits(habits);
    });
  } catch (error) {
    console.error('Error saving habits:', error);
    throw error;
  }
}

export async function upsertHabit(habit: Habit): Promise<Habit[]> {
  try {
    return await enqueueHealthyStorageMutation(HABITS_STORAGE_KEY, async () => {
      const habits = await loadHabitsFromStorage(true);
      const normalized = normalizeHabits([habit])[0];
      if (!normalized) {
        throw new Error('[Habits] Invalid habit');
      }
      const index = habits.findIndex(item => item.id === normalized.id);
      const nextHabits = index >= 0
        ? habits.map((item, itemIndex) => itemIndex === index ? normalized : item)
        : [...habits, normalized];
      await writeHabits(nextHabits);
      return normalizeHabits(nextHabits);
    });
  } catch (error) {
    console.error('Error upserting habit:', error);
    throw error;
  }
}

export async function removeHabit(habitId: string): Promise<Habit[]> {
  try {
    return await enqueueHealthyStorageMutation(HABITS_STORAGE_KEY, async () => {
      const habits = await loadHabitsFromStorage(true);
      const normalizedId = typeof habitId === 'string' ? habitId.trim() : '';
      if (!normalizedId) {
        throw new Error('[Habits] Invalid habit id');
      }
      const nextHabits = habits.filter(item => item.id !== normalizedId);
      await writeHabits(nextHabits);
      return normalizeHabits(nextHabits);
    });
  } catch (error) {
    console.error('Error removing habit:', error);
    throw error;
  }
}

export async function reorderHabits(orderedHabitIds: readonly string[]): Promise<Habit[]> {
  try {
    return await enqueueHealthyStorageMutation(HABITS_STORAGE_KEY, async () => {
      const habits = await loadHabitsFromStorage(true);
      const orderById = new Map(
        orderedHabitIds
          .map(id => typeof id === 'string' ? id.trim() : '')
          .filter(Boolean)
          .map((id, index) => [id, index])
      );
      const nextHabits = habits.map(habit => ({
        ...habit,
        sortOrder: orderById.get(habit.id) ?? orderById.size
      }));
      await writeHabits(nextHabits);
      return normalizeHabits(nextHabits);
    });
  } catch (error) {
    console.error('Error reordering habits:', error);
    throw error;
  }
}

// 情绪记录数据结构
export interface MoodEntry {
  emoji: string;
  note: string;
  timestamp: string;
  entries?: MoodManualEntry[];
}

export interface MoodData {
  [date: string]: MoodEntry;
}

export interface MoodManualEntry {
  id: string;
  text: string;
  createdAt: string;
  updatedAt: string;
}

// 获取情绪数据
function normalizeMoodManualEntry(raw: unknown): MoodManualEntry | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }

  const entry = raw as Partial<MoodManualEntry>;
  const text = typeof entry.text === 'string' ? entry.text.trim() : '';
  if (!text) {
    return null;
  }

  const now = new Date().toISOString();
  return {
    id: typeof entry.id === 'string' && entry.id.trim()
      ? entry.id.trim()
      : `mood-entry-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    text,
    createdAt: typeof entry.createdAt === 'string' && entry.createdAt.trim() ? entry.createdAt.trim() : now,
    updatedAt: typeof entry.updatedAt === 'string' && entry.updatedAt.trim() ? entry.updatedAt.trim() : now
  };
}

function normalizeMoodEntry(raw: unknown): MoodEntry | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }

  const entry = raw as Partial<MoodEntry>;
  const emoji = typeof entry.emoji === 'string' ? entry.emoji.trim() : '';
  const note = typeof entry.note === 'string' ? entry.note.trim() : '';
  const timestamp = typeof entry.timestamp === 'string' && entry.timestamp.trim()
    ? entry.timestamp.trim()
    : new Date().toISOString();
  const entries = Array.isArray(entry.entries)
    ? entry.entries
      .map(normalizeMoodManualEntry)
      .filter((item): item is MoodManualEntry => Boolean(item))
    : [];

  if (!emoji && !note && entries.length === 0) {
    return null;
  }

  return {
    emoji,
    note,
    timestamp,
    ...(entries.length > 0 ? { entries } : {})
  };
}

function normalizeMoodData(rawMoodData: unknown, strict: boolean = false): MoodData {
  if (!rawMoodData || typeof rawMoodData !== 'object' || Array.isArray(rawMoodData)) {
    throw new Error('[Mood] Invalid data format, expected an object');
  }

  const normalized: MoodData = {};
  for (const [date, entry] of Object.entries(rawMoodData as Record<string, unknown>)) {
    const dateKey = typeof date === 'string' ? date.trim() : '';
    if (strict && (!dateKey || !entry || typeof entry !== 'object' || Array.isArray(entry))) {
      throw new Error(`[Mood] Invalid mood entry for date ${date || '<empty>'}`);
    }
    if (strict) {
      const manualEntries = (entry as Partial<MoodEntry>).entries;
      if (manualEntries !== undefined) {
        if (!Array.isArray(manualEntries)) {
          throw new Error(`[Mood] Invalid manual entries for date ${dateKey}`);
        }
        manualEntries.forEach((manualEntry, index) => {
          if (!normalizeMoodManualEntry(manualEntry)) {
            throw new Error(`[Mood] Invalid manual entry for date ${dateKey} at index ${index}`);
          }
        });
      }
    }
    const normalizedEntry = normalizeMoodEntry(entry);
    if (strict && !normalizedEntry) {
      throw new Error(`[Mood] Invalid mood entry for date ${dateKey}`);
    }
    if (dateKey && normalizedEntry) {
      normalized[dateKey] = normalizedEntry;
    }
  }
  return normalized;
}

async function loadMoodDataFromStorage(strict: boolean): Promise<MoodData> {
  const plugin = requireStoragePlugin(
    translate('api.errors.pluginSaveUnavailable', 'Plugin is not initialized, unable to read data')
  );
  return readPluginStorageData(
    MOOD_STORAGE_KEY,
    async () => {
      const data = await plugin.loadData(MOOD_STORAGE_KEY);
      if (isMissingPluginStorageValue(data)) {
        return {};
      }

      const parsed: unknown = typeof data === 'string' ? JSON.parse(data) : data;
      return normalizeMoodData(parsed, strict);
    },
    { force: strict }
  );
}

async function writeMoodData(moodData: MoodData): Promise<void> {
  const plugin = requireStoragePlugin(
    translate('api.errors.pluginSaveUnavailable', 'Plugin is not initialized, unable to save data')
  );
  const normalized = normalizeMoodData(moodData || {});
  await plugin.saveData(MOOD_STORAGE_KEY, normalized);
  updatePluginStorageReadCache(MOOD_STORAGE_KEY, normalized);
}

export async function getMoodData(): Promise<MoodData> {
  try {
    const moodData = await loadMoodDataFromStorage(false);
    clearStorageHealthFailure(MOOD_STORAGE_KEY);
    return moodData;
  } catch (error) {
    markStorageHealthFailure(MOOD_STORAGE_KEY, error);
    console.error('Error reading mood data:', error);
    return {};
  }
}

// 保存情绪数据
export async function saveMoodData(moodData: MoodData): Promise<void> {
  try {
    await enqueueHealthyStorageMutation(MOOD_STORAGE_KEY, async () => {
      await loadMoodDataFromStorage(true);
      await writeMoodData(moodData);
    });
  } catch (error) {
    console.error('Error saving mood data:', error);
    throw error;
  }
}

export async function upsertMoodEntry(date: string, entry: MoodEntry): Promise<MoodData> {
  try {
    return await enqueueHealthyStorageMutation(MOOD_STORAGE_KEY, async () => {
      const moodData = await loadMoodDataFromStorage(true);
      const dateKey = typeof date === 'string' ? date.trim() : '';
      const normalizedEntry = normalizeMoodEntry(entry);
      if (!dateKey || !normalizedEntry) {
        throw new Error('[Mood] Invalid date or mood entry');
      }
      const nextMoodData = { ...moodData, [dateKey]: normalizedEntry };
      await writeMoodData(nextMoodData);
      return normalizeMoodData(nextMoodData);
    });
  } catch (error) {
    console.error('Error upserting mood entry:', error);
    throw error;
  }
}

export async function removeMoodEntry(date: string): Promise<MoodData> {
  try {
    return await enqueueHealthyStorageMutation(MOOD_STORAGE_KEY, async () => {
      const moodData = await loadMoodDataFromStorage(true);
      const dateKey = typeof date === 'string' ? date.trim() : '';
      if (!dateKey) {
        throw new Error('[Mood] Invalid date');
      }
      const nextMoodData = { ...moodData };
      delete nextMoodData[dateKey];
      await writeMoodData(nextMoodData);
      return normalizeMoodData(nextMoodData);
    });
  } catch (error) {
    console.error('Error removing mood entry:', error);
    throw error;
  }
}

// **************************************** Focus Timer ****************************************

export interface DailyFocusRecord {
  date: string; // YYYY-MM-DD
  sessions: number;
  minutes: number;
  timestamp: number;
}

export interface FocusSessionRecord {
  id: string;
  date: string; // YYYY-MM-DD
  minutes: number;
  timestamp: number;
  targetType: 'habit' | 'task' | 'tag' | 'goal' | 'unlinked';
  targetId?: string;
  targetName?: string;
  targetEmoji?: string;
  targetBlockId?: string;
  note?: string;
}

export interface FocusSessionTargetInput {
  type: 'habit' | 'task' | 'tag' | 'goal';
  id: string;
  name: string;
  emoji?: string;
  blockId?: string;
}

export interface FocusTimerData {
  dailyRecords: DailyFocusRecord[];
  sessionRecords: FocusSessionRecord[];
}

export interface FocusStatsSummary {
  totalSessions: number;
  totalMinutes: number;
  todaySessions: number;
  todayMinutes: number;
  recentDays: DailyFocusRecord[]; // 最近 7 天记录
}

type FocusTimerMutationResult<T> = {
  value: T;
  changed: boolean;
};

function createEmptyFocusTimerData(): FocusTimerData {
  return { dailyRecords: [], sessionRecords: [] };
}

function assertValidStoredDailyFocusRecords(records: unknown[]): void {
  records.forEach((record, index) => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new Error(`[FocusTimer] Invalid daily record at index ${index}`);
    }

    const candidate = record as Partial<DailyFocusRecord>;
    if (
      typeof candidate.date !== 'string'
      || !isValidFocusDate(candidate.date)
      || typeof candidate.sessions !== 'number'
      || !Number.isFinite(candidate.sessions)
      || typeof candidate.minutes !== 'number'
      || !Number.isFinite(candidate.minutes)
      || typeof candidate.timestamp !== 'number'
      || !Number.isFinite(candidate.timestamp)
    ) {
      throw new Error(`[FocusTimer] Invalid daily record at index ${index}`);
    }
  });
}

function normalizeFocusTimerData(rawData: unknown, strict: boolean = false): FocusTimerData {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
    throw new Error('[FocusTimer] Invalid data format, expected an object');
  }

  const parsed = rawData as Partial<FocusTimerData>;
  if (strict && !Array.isArray(parsed.dailyRecords)) {
    throw new Error('[FocusTimer] Invalid data format, expected dailyRecords array');
  }
  if (parsed.dailyRecords !== undefined && !Array.isArray(parsed.dailyRecords)) {
    throw new Error('[FocusTimer] Invalid daily records format, expected an array');
  }
  if (parsed.sessionRecords !== undefined && !Array.isArray(parsed.sessionRecords)) {
    throw new Error('[FocusTimer] Invalid session records format, expected an array');
  }

  const dailyRecords = Array.isArray(parsed.dailyRecords) ? parsed.dailyRecords : [];
  const sessionRecords = normalizeFocusSessionRecords(parsed.sessionRecords);
  if (strict) {
    assertValidStoredDailyFocusRecords(dailyRecords);
    if (Array.isArray(parsed.sessionRecords) && sessionRecords.length !== parsed.sessionRecords.length) {
      throw new Error('[FocusTimer] Invalid session record');
    }
  }

  return {
    dailyRecords,
    sessionRecords
  };
}

async function loadFocusTimerDataFromStorage(strict: boolean): Promise<FocusTimerData> {
  const plugin = requireStoragePlugin(
    translate('api.errors.pluginSaveUnavailable', 'Plugin is not initialized, unable to read data')
  );
  return readPluginStorageData(
    FOCUS_TIMER_STORAGE_KEY,
    async () => {
      const data = await plugin.loadData(FOCUS_TIMER_STORAGE_KEY);
      if (isMissingPluginStorageValue(data)) {
        return createEmptyFocusTimerData();
      }

      const parsed: unknown = typeof data === 'string' ? JSON.parse(data) : data;
      return normalizeFocusTimerData(parsed, strict);
    },
    { force: strict }
  );
}

async function writeFocusTimerData(data: FocusTimerData): Promise<void> {
  const plugin = requireStoragePlugin(
    translate('api.errors.pluginSaveUnavailable', 'Plugin is not initialized, unable to save data')
  );
  const normalized = normalizeFocusTimerData(data, true);
  await plugin.saveData(FOCUS_TIMER_STORAGE_KEY, {
    dailyRecords: normalized.dailyRecords,
    sessionRecords: normalized.sessionRecords
  });
  updatePluginStorageReadCache(FOCUS_TIMER_STORAGE_KEY, normalized);
}

async function mutateFocusTimerData<T>(
  mutation: (data: FocusTimerData) => FocusTimerMutationResult<T>
): Promise<T> {
  return enqueueHealthyStorageMutation(FOCUS_TIMER_STORAGE_KEY, async () => {
    const data = await loadFocusTimerDataFromStorage(true);
    const result = mutation(data);
    if (result.changed) {
      await writeFocusTimerData(data);
    }
    return result.value;
  });
}

// 获取专注计时数据
export async function getFocusTimerData(options: { strict?: boolean } = {}): Promise<FocusTimerData> {
  try {
    const data = await loadFocusTimerDataFromStorage(options.strict === true);
    clearStorageHealthFailure(FOCUS_TIMER_STORAGE_KEY);
    return data;
  } catch (error) {
    if (options.strict) {
      markStorageHealthFailure(FOCUS_TIMER_STORAGE_KEY, error);
      throw error;
    }
    if (isPluginLifecycleEndedError(error)) {
      return createEmptyFocusTimerData();
    }
    markStorageHealthFailure(FOCUS_TIMER_STORAGE_KEY, error);
    console.error('Error reading focus timer data:', error);
    return createEmptyFocusTimerData();
  }
}

export async function getFocusStatsSummary(): Promise<FocusStatsSummary> {
  try {
    const data = await getFocusTimerData();
    const today = formatLocalDate(new Date());

    const totalSessions = data.dailyRecords.reduce((sum, record) => sum + record.sessions, 0);
    const totalMinutes = data.dailyRecords.reduce((sum, record) => sum + record.minutes, 0);
    const todayRecord = data.dailyRecords.find(record => record.date === today);

    const recentDays = data.dailyRecords
      .filter(record => {
        const recordDate = new Date(record.date);
        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
        return recordDate >= sevenDaysAgo;
      })
      .sort((a, b) => b.timestamp - a.timestamp);

    return {
      totalSessions,
      totalMinutes,
      todaySessions: todayRecord?.sessions || 0,
      todayMinutes: todayRecord?.minutes || 0,
      recentDays
    };
  } catch (error) {
    console.error('Error getting focus stats summary:', error);
    return {
      totalSessions: 0,
      totalMinutes: 0,
      todaySessions: 0,
      todayMinutes: 0,
      recentDays: []
    };
  }
}

// 保存专注计时数据
export async function saveFocusTimerData(data: FocusTimerData): Promise<void> {
  try {
    await enqueueHealthyStorageMutation(FOCUS_TIMER_STORAGE_KEY, async () => {
      await loadFocusTimerDataFromStorage(true);
      await writeFocusTimerData(data);
    });
  } catch (error) {
    console.error('Error saving focus timer data:', error);
    throw error;
  }
}

function normalizeFocusSessionRecords(records: unknown): FocusSessionRecord[] {
  if (!Array.isArray(records)) {
    return [];
  }

  const normalized: FocusSessionRecord[] = [];

  for (const item of records) {
    if (!item || typeof item !== 'object') {
      continue;
    }

    const record = item as Partial<FocusSessionRecord>;
    const minutes = typeof record.minutes === 'number'
      ? record.minutes
      : Number(record.minutes);
    const timestamp = typeof record.timestamp === 'number'
      ? record.timestamp
      : Number(record.timestamp);
    const date = typeof record.date === 'string' ? record.date.trim() : '';

    if (!isValidFocusDate(date) || !Number.isFinite(minutes) || minutes <= 0 || !Number.isFinite(timestamp)) {
      continue;
    }

    const targetType = record.targetType === 'habit' || record.targetType === 'task' || record.targetType === 'tag' || record.targetType === 'goal'
      ? record.targetType
      : 'unlinked';
    const targetId = typeof record.targetId === 'string' && record.targetId.trim().length > 0
      ? record.targetId.trim()
      : undefined;
    const targetName = typeof record.targetName === 'string' && record.targetName.trim().length > 0
      ? record.targetName.trim()
      : undefined;
    const targetEmoji = typeof record.targetEmoji === 'string' && record.targetEmoji.trim().length > 0
      ? record.targetEmoji.trim()
      : undefined;
    const targetBlockId = typeof record.targetBlockId === 'string' && record.targetBlockId.trim().length > 0
      ? record.targetBlockId.trim()
      : undefined;

    normalized.push({
      id: typeof record.id === 'string' && record.id.trim().length > 0
        ? record.id.trim()
        : `focus-session-${timestamp}-${normalized.length}`,
      date,
      minutes,
      timestamp,
      targetType,
      targetId,
      targetName,
      targetEmoji,
      targetBlockId,
      note: typeof record.note === 'string' ? record.note.trim() || undefined : undefined
    });
  }

  return normalized;
}

function isValidFocusDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  return formatLocalDate(new Date(year, month - 1, day, 12)) === value;
}

export async function addFocusSession(
  duration: number,
  target: FocusSessionTargetInput | null = null,
  options: { date?: string; timestamp?: number; sessionId?: string; note?: string } = {}
): Promise<void> {
  try {
    await mutateFocusTimerData((data) => {
      const today = formatLocalDate(new Date());
      const date = typeof options.date === 'string' && isValidFocusDate(options.date)
        ? options.date
        : today;
      const now = Number.isFinite(options.timestamp) ? Number(options.timestamp) : Date.now();
      const sessionId = typeof options.sessionId === 'string' && options.sessionId.trim().length > 0
        ? options.sessionId.trim()
        : `focus-session-${now}-${Math.random().toString(36).slice(2, 8)}`;

      // Retrying a completed write must not add the same session twice.
      if (data.sessionRecords.some(record => record.id === sessionId)) {
        return { value: undefined, changed: false };
      }

      let todayRecord = data.dailyRecords.find(record => record.date === date);
      if (todayRecord) {
        todayRecord.sessions += 1;
        todayRecord.minutes += duration;
        todayRecord.timestamp = now;
      } else {
        data.dailyRecords.push({
          date,
          sessions: 1,
          minutes: duration,
          timestamp: now
        });
      }

      data.sessionRecords.push({
        id: sessionId,
        date,
        minutes: duration,
        timestamp: now,
        targetType: target?.type ?? 'unlinked',
        targetId: target?.id,
        targetName: target?.name,
        targetEmoji: target?.emoji,
        targetBlockId: target?.blockId,
        note: options.note?.trim() || undefined
      });

      return { value: undefined, changed: true };
    });
  } catch (error) {
    console.error('Error adding focus session:', error);
    throw error;
  }
}

export async function upsertFocusSessionRecord(
  sessionId: string,
  duration: number,
  target: FocusSessionTargetInput | null = null
): Promise<void> {
  try {
    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    const minutes = Math.max(0, Math.floor(Number(duration) || 0));
    if (!normalizedSessionId || minutes <= 0) {
      return;
    }

    await mutateFocusTimerData((data) => {
      const today = formatLocalDate(new Date());
      const now = Date.now();
      const existingRecord = data.sessionRecords.find(record => record.id === normalizedSessionId);
      const recordDate = existingRecord?.date || today;
      const previousMinutes = existingRecord ? Math.max(0, Math.floor(Number(existingRecord.minutes) || 0)) : 0;
      const minuteDelta = minutes - previousMinutes;

      if (existingRecord && minuteDelta <= 0) {
        existingRecord.timestamp = now;
        existingRecord.targetType = target?.type ?? existingRecord.targetType ?? 'unlinked';
        existingRecord.targetId = target?.id ?? existingRecord.targetId;
        existingRecord.targetName = target?.name ?? existingRecord.targetName;
        existingRecord.targetEmoji = target?.emoji ?? existingRecord.targetEmoji;
        existingRecord.targetBlockId = target?.blockId ?? existingRecord.targetBlockId;
        return { value: undefined, changed: true };
      }

      let dailyRecord = data.dailyRecords.find(record => record.date === recordDate);
      if (!dailyRecord) {
        dailyRecord = {
          date: recordDate,
          sessions: 0,
          minutes: 0,
          timestamp: now
        };
        data.dailyRecords.push(dailyRecord);
      }

      if (existingRecord) {
        existingRecord.minutes = minutes;
        existingRecord.timestamp = now;
        existingRecord.targetType = target?.type ?? existingRecord.targetType ?? 'unlinked';
        existingRecord.targetId = target?.id ?? existingRecord.targetId;
        existingRecord.targetName = target?.name ?? existingRecord.targetName;
        existingRecord.targetEmoji = target?.emoji ?? existingRecord.targetEmoji;
        existingRecord.targetBlockId = target?.blockId ?? existingRecord.targetBlockId;
        dailyRecord.minutes += minuteDelta;
        dailyRecord.timestamp = now;
      } else {
        data.sessionRecords.push({
          id: normalizedSessionId,
          date: recordDate,
          minutes,
          timestamp: now,
          targetType: target?.type ?? 'unlinked',
          targetId: target?.id,
          targetName: target?.name,
          targetEmoji: target?.emoji,
          targetBlockId: target?.blockId
        });
        dailyRecord.sessions += 1;
        dailyRecord.minutes += minutes;
        dailyRecord.timestamp = now;
      }

      return { value: undefined, changed: true };
    });
  } catch (error) {
    console.error('Error upserting focus session:', error);
    throw error;
  }
}

export async function editFocusSessionRecord(
  sessionId: string,
  changes: { date: string; minutes: number; note?: string }
): Promise<void> {
  await mutateFocusTimerData(data => {
    const record = data.sessionRecords.find(item => item.id === sessionId);
    if (!record) throw new Error('[FocusTimer] Session no longer exists');
    const [year, month, day] = changes.date.split('-').map(Number);
    const date = new Date(year, month - 1, day, 12);
    if (formatLocalDate(date) !== changes.date || !Number.isFinite(changes.minutes) || changes.minutes < 1) {
      throw new Error('[FocusTimer] Invalid session');
    }
    const oldDate = record.date;
    const oldMinutes = record.minutes;
    const previous = data.dailyRecords.find(item => item.date === oldDate);
    if (previous) {
      previous.sessions = Math.max(0, previous.sessions - 1);
      previous.minutes = Math.max(0, previous.minutes - oldMinutes);
    }
    let next = data.dailyRecords.find(item => item.date === changes.date);
    if (!next) {
      next = { date: changes.date, sessions: 0, minutes: 0, timestamp: Date.now() };
      data.dailyRecords.push(next);
    }
    next.sessions += 1;
    next.minutes += Math.round(changes.minutes);
    next.timestamp = Date.now();
    record.minutes = Math.round(changes.minutes);
    record.date = changes.date;
    record.note = changes.note?.trim() || undefined;
    if (oldDate !== changes.date) {
      const time = new Date(record.timestamp);
      date.setHours(time.getHours(), time.getMinutes(), time.getSeconds(), time.getMilliseconds());
      record.timestamp = date.getTime();
    }
    data.dailyRecords = data.dailyRecords.filter(item => item.sessions > 0 || item.minutes > 0);
    return { value: undefined, changed: true };
  });
}

export async function updateFocusSessionRecordTimestamp(
  sessionId: string,
  timestamp: number
): Promise<boolean> {
  try {
    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    const nextTimestamp = Number(timestamp);
    if (!normalizedSessionId || !Number.isFinite(nextTimestamp) || nextTimestamp <= 0) {
      return false;
    }

    return await mutateFocusTimerData((data) => {
      const record = data.sessionRecords.find(item => item.id === normalizedSessionId);
      if (!record) return { value: false, changed: false };

      const previousDate = record.date;
      const nextDate = formatLocalDate(new Date(nextTimestamp));
      const minutes = Math.max(0, Math.floor(Number(record.minutes) || 0));
      const previousDaily = data.dailyRecords.find(item => item.date === previousDate);
      if (previousDaily) {
        previousDaily.sessions = Math.max(0, Math.floor(Number(previousDaily.sessions) || 0) - 1);
        previousDaily.minutes = Math.max(0, Math.floor(Number(previousDaily.minutes) || 0) - minutes);
        previousDaily.timestamp = Date.now();
      }

      let nextDaily = data.dailyRecords.find(item => item.date === nextDate);
      if (!nextDaily) {
        nextDaily = { date: nextDate, sessions: 0, minutes: 0, timestamp: Date.now() };
        data.dailyRecords.push(nextDaily);
      }
      nextDaily.sessions += 1;
      nextDaily.minutes += minutes;
      nextDaily.timestamp = Date.now();

      record.date = nextDate;
      record.timestamp = nextTimestamp;
      data.dailyRecords = data.dailyRecords.filter(item => item.sessions > 0 || item.minutes > 0);
      return { value: true, changed: true };
    });
  } catch (error) {
    console.error('Error updating focus session timestamp:', error);
    throw error;
  }
}

export async function deleteFocusSessionRecord(sessionId: string): Promise<boolean> {
  try {
    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!normalizedSessionId) {
      return false;
    }

    return await mutateFocusTimerData((data) => {
      const targetIndex = data.sessionRecords.findIndex(record => record.id === normalizedSessionId);
      if (targetIndex < 0) {
        return { value: false, changed: false };
      }

      const [removedRecord] = data.sessionRecords.splice(targetIndex, 1);
      const recordDate = typeof removedRecord.date === 'string' ? removedRecord.date.trim() : '';
      const removedMinutes = Math.max(0, Math.floor(Number(removedRecord.minutes) || 0));
      const dailyRecord = recordDate
        ? data.dailyRecords.find(record => record.date === recordDate)
        : undefined;

      if (dailyRecord) {
        dailyRecord.sessions = Math.max(0, Math.floor(Number(dailyRecord.sessions) || 0) - 1);
        dailyRecord.minutes = Math.max(0, Math.floor(Number(dailyRecord.minutes) || 0) - removedMinutes);
        dailyRecord.timestamp = Date.now();

        if (dailyRecord.sessions <= 0 && dailyRecord.minutes <= 0) {
          data.dailyRecords = data.dailyRecords.filter(record => record !== dailyRecord);
        }
      }

      return { value: true, changed: true };
    });
  } catch (error) {
    console.error('Error deleting focus session:', error);
    throw error;
  }
}

export async function getMonthlyRecords(year: number, month: number): Promise<DailyFocusRecord[]> {
  try {
    const data = await getFocusTimerData();
    
    const monthlyRecords = data.dailyRecords.filter(record => {
      const recordDate = new Date(record.date);
      return recordDate.getFullYear() === year && recordDate.getMonth() === month;
    });
    
    return monthlyRecords;
  } catch (error) {
    console.error('Error getting monthly records:', error);
    return [];
  }
}

// **************************************** Task Manager ****************************************

export interface SiyuanBlock {
  id: string;
  content: string;
  box: string;
  hpath: string;
  sort?: string | number;
  updated: string;
  created: string;
  markdown: string;
  parent_id: string;
  root_id: string;
  type: string;
  subtype: string;
  memo?: string;
}

export interface SiyuanRequestPayload {
  dataType?: string;
  data?: string;
  nextID?: string;
  previousID?: string;
  parentID?: string;
  [key: string]: unknown;
}

export interface SiyuanRequestHeader {
  name?: string;
  value?: string;
  [key: string]: unknown;
}

export interface BlockDOMResponse {
  dom: string;
  [key: string]: unknown;
}

/**
 * Several independently mounted task surfaces request the same document DOM
 * during a reconciliation burst. A short shared cache and per-block in-flight
 * coalescing prevents that burst from becoming hundreds of duplicate RPCs.
 */
const BLOCK_DOM_CACHE_TTL_MS = 5_000;
const BLOCK_DOM_CACHE_MAX_ENTRIES = 512;
const BLOCK_ATTRS_CACHE_TTL_MS = 5_000;
const BLOCK_ATTRS_CACHE_MAX_ENTRIES = 1_024;
// The task-tree scan touches a large number of non-task ancestors. Retain
// their parent links across the nearby task views that start together, then
// clear them together with DOM data after a document mutation.
const TASK_PARENT_CACHE_MAX_ENTRIES = 50_000;

type BlockDOMCacheEntry = {
  data: BlockDOMResponse;
  expiresAt: number;
};

type BlockAttrs = { [key: string]: string };

type BlockAttrsCacheEntry = {
  data: BlockAttrs;
  expiresAt: number;
};

const blockDOMCache = new Map<string, BlockDOMCacheEntry>();
const blockDOMInFlight = new Map<string, Promise<BlockDOMResponse | undefined>>();
const pendingBlockDOMIds = new Set<string>();
const pendingBlockDOMWaiters = new Map<string, Array<(dom: BlockDOMResponse | undefined) => void>>();
let blockDOMFlushScheduled = false;
const blockAttrsCache = new Map<string, BlockAttrsCacheEntry>();
const blockAttrsInFlight = new Map<string, Promise<BlockAttrs>>();
const taskParentCache = new Map<string, string>();
let blockDOMCacheGeneration = 0;
let blockAttrsCacheGeneration = 0;
let taskParentCacheGeneration = 0;

function normalizeBlockDOMIds(ids: Iterable<string>): string[] {
  const normalized = new Set<string>();
  for (const id of ids) {
    if (typeof id !== 'string') continue;
    const value = id.trim();
    if (value) normalized.add(value);
  }
  return Array.from(normalized);
}

function pruneBlockDOMCache(now: number): void {
  for (const [id, entry] of blockDOMCache) {
    if (entry.expiresAt <= now) {
      blockDOMCache.delete(id);
    }
  }
}

function getCachedBlockDOM(id: string, now: number): BlockDOMResponse | undefined {
  const entry = blockDOMCache.get(id);
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    blockDOMCache.delete(id);
    return undefined;
  }
  return entry.data;
}

function cacheBlockDOM(id: string, data: BlockDOMResponse): void {
  blockDOMCache.delete(id);
  blockDOMCache.set(id, {
    data,
    expiresAt: Date.now() + BLOCK_DOM_CACHE_TTL_MS
  });

  while (blockDOMCache.size > BLOCK_DOM_CACHE_MAX_ENTRIES) {
    const oldestId = blockDOMCache.keys().next().value;
    if (!oldestId) break;
    blockDOMCache.delete(oldestId);
  }
}

function normalizeBlockAttrsId(id: unknown): string {
  return typeof id === 'string' ? id.trim() : '';
}

function cloneBlockAttrs(attrs: BlockAttrs | null | undefined): BlockAttrs {
  return attrs && typeof attrs === 'object' ? { ...attrs } : {};
}

function getCachedBlockAttrs(id: string, now: number): BlockAttrs | undefined {
  const entry = blockAttrsCache.get(id);
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    blockAttrsCache.delete(id);
    return undefined;
  }
  return entry.data;
}

function cacheBlockAttrs(id: string, attrs: BlockAttrs): void {
  blockAttrsCache.delete(id);
  blockAttrsCache.set(id, {
    data: cloneBlockAttrs(attrs),
    expiresAt: Date.now() + BLOCK_ATTRS_CACHE_TTL_MS
  });

  while (blockAttrsCache.size > BLOCK_ATTRS_CACHE_MAX_ENTRIES) {
    const oldestId = blockAttrsCache.keys().next().value;
    if (!oldestId) break;
    blockAttrsCache.delete(oldestId);
  }
}

function cacheTaskParent(id: string, parentId: string, generation = taskParentCacheGeneration): void {
  if (generation !== taskParentCacheGeneration) return;
  taskParentCache.delete(id);
  taskParentCache.set(id, parentId);

  while (taskParentCache.size > TASK_PARENT_CACHE_MAX_ENTRIES) {
    const oldestId = taskParentCache.keys().next().value;
    if (!oldestId) break;
    taskParentCache.delete(oldestId);
  }
}

/** Invalidate all DOM snapshots after a document mutation. */
export function invalidateBlockDOMCache(): void {
  blockDOMCacheGeneration += 1;
  blockAttrsCacheGeneration += 1;
  taskParentCacheGeneration += 1;
  // A request begun before an edit must not populate the cache after it.
  blockDOMInFlight.clear();
  blockDOMCache.clear();
  pendingBlockDOMIds.clear();
  pendingBlockDOMWaiters.forEach((waiters) => waiters.forEach(resolve => resolve(undefined)));
  pendingBlockDOMWaiters.clear();
  blockDOMFlushScheduled = false;
  blockAttrsInFlight.clear();
  blockAttrsCache.clear();
  taskParentCache.clear();
}

function scheduleBlockDOMLoad(id: string): Promise<BlockDOMResponse | undefined> {
  const existing = blockDOMInFlight.get(id);
  if (existing) return existing;

  const promise = new Promise<BlockDOMResponse | undefined>((resolve) => {
    const waiters = pendingBlockDOMWaiters.get(id) || [];
    waiters.push(resolve);
    pendingBlockDOMWaiters.set(id, waiters);
    pendingBlockDOMIds.add(id);
  });
  blockDOMInFlight.set(id, promise);

  if (!blockDOMFlushScheduled) {
    blockDOMFlushScheduled = true;
    queueMicrotask(() => {
      blockDOMFlushScheduled = false;
      const ids = Array.from(pendingBlockDOMIds);
      pendingBlockDOMIds.clear();
      if (ids.length === 0) return;
      const generation = blockDOMCacheGeneration;
      const batchEntries = ids.map((queuedId) => {
        const entry = {
          id: queuedId,
          promise: blockDOMInFlight.get(queuedId),
          waiters: pendingBlockDOMWaiters.get(queuedId) || []
        };
        pendingBlockDOMWaiters.delete(queuedId);
        return entry;
      });
      void loadBlockDOMBatch(ids).then((loaded) => {
        batchEntries.forEach((entry) => {
          const dom = generation === blockDOMCacheGeneration
            ? loaded.get(entry.id)
            : undefined;
          if (dom) cacheBlockDOM(entry.id, dom);
          entry.waiters.forEach(resolve => resolve(dom));
        });
      }).catch(() => {
        batchEntries.forEach(entry => entry.waiters.forEach(resolve => resolve(undefined)));
      }).finally(() => {
        batchEntries.forEach((entry) => {
          if (blockDOMInFlight.get(entry.id) === entry.promise) {
            blockDOMInFlight.delete(entry.id);
          }
        });
      });
    });
  }
  return promise;
}

const DEBUG = false;

export const TASK_CONFIG = {
  CACHE_VERSION: 12,
  CACHE_DURATION: 10 * 60 * 1000,
  BATCH_SIZE: 10,
  SQL_PAGE_SIZE: 1000,
  MAX_SQL_SCAN: 20000,
  MAX_SUBTASK_DEPTH: 10,
  MAX_DOM_ORDER_SYNC: 120,
  // 512 IDs is about a 10 KB SQL payload for SiYuan block IDs. It is already
  // the proven batch size of the kernel DOM API and prevents a large task tree
  // from turning one ancestor walk into hundreds of SQL round trips.
  PARENT_LOOKUP_BATCH_SIZE: 512,
  DEBOUNCE_DELAY: 2000,
  SKIP_DELAY: 500,
  MUTATION_SKIP_DURATION: 1000,
  RECENT_TASK_WINDOW: 5000
} as const;

export function unicodeToEmoji(icon: string | undefined): string {
  if (!icon) return getDefaultDocumentIconValue();
  
  const hasEmoji = /^[\u{1F300}-\u{1F9FF}]/u.test(icon);
  if (hasEmoji) return icon;
  
  const isUnicodeCodePoint = /^[0-9a-fA-F]{4,5}$/.test(icon);
  if (isUnicodeCodePoint) {
    try {
      const codePoint = parseInt(icon, 16);
      return String.fromCodePoint(codePoint);
    } catch {
      return getDefaultDocumentIconValue();
    }
  }
  
  return icon;
}

/** Load document icon attributes for many blocks with bounded SQL payloads. */
export async function getBlockAttrsBatch(ids: string[]): Promise<Map<string, BlockAttrs>> {
  const uniqueIds = Array.from(new Set(
    ids
      .map(id => normalizeBlockAttrsId(id))
      .filter(id => id.length > 0)
  ));
  if (uniqueIds.length === 0) return new Map();

  const result = new Map<string, BlockAttrs>();
  // Keep the SQL payload bounded while replacing one RPC per root document
  // with one query per chunk.
  const batchSize = 512;

  for (let i = 0; i < uniqueIds.length; i += batchSize) {
    const batch = uniqueIds.slice(i, i + batchSize);
    const idsClause = batch.map(id => `'${escapeSqlLiteral(id)}'`).join(',');
    try {
      const rows = await sql(`
        SELECT block_id, value
        FROM attributes
        WHERE name = 'icon'
          AND block_id IN (${idsClause})
      `) as Array<{ block_id?: string; value?: string }>;

      for (const row of rows || []) {
        if (typeof row?.block_id !== 'string' || row.block_id.length === 0) continue;
        const value = typeof row.value === 'string' ? row.value : '';
        result.set(row.block_id, { icon: value });
      }
    } catch (error) {
      log_debug('Failed to batch get block attrs', { error, count: batch.length });
      // Preserve the previous best-effort behavior for kernels that reject
      // this SQL shape or do not expose the icon attribute table.
      const attrsArray = await Promise.all(batch.map(id => getBlockAttrs(id).catch(() => ({}))));
      batch.forEach((id, index) => result.set(id, attrsArray[index] || {}));
    }
  }

  return result;
}

function handleError(operation: string, error: unknown, context?: Record<string, unknown>): void {
  const errorInfo = {
    operation,
    message: error instanceof Error ? error.message : String(error),
    context,
    timestamp: new Date().toISOString()
  };
  
  console.error(`[TaskAPI Error] ${operation}:`, errorInfo);
}

function log_debug(msg: string, data?: any) {
  if (DEBUG) {
    console.log(`[TaskAPI Debug] ${msg}`, data || '');
  }
}

export interface EmojiConfig {
  [key: string]: unknown;
  [key: number]: unknown;
}

/** A status is user-configurable; built-in values remain supported for compatibility. */
export type TaskStatus = string;
export type TaskPriority = 'none' | 'high' | 'medium' | 'low';
export type TaskType = 'standalone' | 'block';
const TASK_COMPLETED_AT_ATTR = 'custom-task-completed-at';
const TASK_STATUS_AUTOMATIC_ATTR = 'custom-task-status-automatic';

export function buildTaskStatusAttrs(
  status: TaskStatus,
  completedAt?: string,
  automatic = false
): Record<string, string> {
  if (isCompletedTaskStatus(status)) {
    const normalizedCompletedAt = typeof completedAt === 'string' && completedAt.trim().length > 0
      ? completedAt.trim()
      : new Date().toISOString();
    return {
      'custom-task-status': status,
      [TASK_STATUS_AUTOMATIC_ATTR]: automatic ? '1' : '',
      [TASK_COMPLETED_AT_ATTR]: normalizedCompletedAt
    };
  }

  return {
    'custom-task-status': status,
    [TASK_STATUS_AUTOMATIC_ATTR]: automatic ? '1' : '',
    [TASK_COMPLETED_AT_ATTR]: ''
  };
}

function taskStatusToTaskMarker(status: TaskStatus | undefined): " " | "x" | "/" | "-" {
  return taskStatusToSiyuanTaskMarker(status);
}

async function syncTaskListItemMarkerByStatus(
  blockId: BlockId,
  status: TaskStatus | undefined
): Promise<void> {
  const marker = taskStatusToTaskMarker(status);
  await updateTaskListItemMarker(blockId, marker);
}

export interface Task {
  id: string;
  taskId?: string;
  sourceBlockId?: string;
  type: TaskType;
  title: string;
  status: TaskStatus;
  /** Internal persistence hint used when a status is controlled by task dates. */
  statusAutomatic?: boolean;
  priority: TaskPriority;
  pinned?: boolean;
  dueDate?: string;
  startDate?: string;
  dueTime?: string;
  startTime?: string;
  tags: string[];
  groupId?: string;
  description?: string;
  reminderType?: TaskReminderType;
  reminderCustomTime?: string;
  focusEstimate?: TaskFocusEstimate;
  subtasks?: SubTask[];
  blockId?: string;
  blockSort?: string;
  documentOrder?: number;
  rootId?: string;
  hPath?: string;
  notebookId?: string;
  icon?: string;
  backgroundColor?: string;
  urgent?: boolean;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  archived?: boolean;
  archivedAt?: string;
  archiveReason?: 'manual' | 'auto';
  repeatSeriesId?: string;
  repeatFrequency?: RepeatFrequency;
  repeatInstanceDate?: string;
  isVirtual?: boolean;
  /** Transient flag for a virtual recurrence whose occurrence spans a date window. */
  isRepeatWindow?: boolean;
}

/**
 * A subtask is persisted as an ordinary task-list block. Keeping the full
 * task shape here lets every task editor capability work at any tree depth.
 */
export type SubTask = Pick<Task, 'id' | 'title'> & Partial<Omit<Task, 'id' | 'title' | 'subtasks'>> & {
  /** Compatibility state for compact tree renderers; mirrors `status`. */
  completed: boolean;
  subtasks?: SubTask[];
  /** The list-item block that owns this task. */
  nodeId?: string;
};

export interface TaskFocusEstimate {
  unit: 'minutes' | 'pomodoros';
  value: number;
}

export function parseTaskFocusEstimate(value: unknown): TaskFocusEstimate | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  try {
    const parsed = JSON.parse(value);
    const amount = Number(parsed?.value);
    if ((parsed?.unit === 'minutes' || parsed?.unit === 'pomodoros') && Number.isFinite(amount) && amount > 0) {
      return { unit: parsed.unit, value: Math.min(9999, Math.round(amount)) };
    }
  } catch {
    // Ignore malformed attribute values.
  }
  return undefined;
}

export function serializeTaskFocusEstimate(value: TaskFocusEstimate | undefined): string {
  return value ? JSON.stringify(value) : '';
}

export interface TaskGroup {
  id: string;
  name: string;
  /** Optional emoji or custom icon selected from SiYuan's icon picker. */
  icon?: string;
  color?: string;
  hidden?: boolean;
  order?: number;
  createdAt?: string;
  updatedAt?: string;
  /** Empty for a root tag. Parent tags form a tree, never a graph. */
  parentId?: string;
}

/** Preferred name for the shared task / habit taxonomy. */
export type Tag = TaskGroup;

interface TaskGroupStorage {
  version: number;
  groups: TaskGroup[];
  updatedAt: string;
}

const TAGS_STORAGE_KEY = 'Pinch-tags.json';
const LEGACY_TASK_GROUPS_STORAGE_KEY = 'Pinch-task-groups.json';
const TAGS_STORAGE_READ_CACHE_KEY = `${TAGS_STORAGE_KEY}:${LEGACY_TASK_GROUPS_STORAGE_KEY}`;
const TAGS_STORAGE_VERSION = 2;
/** Root is level 1, so a tag may have at most two ancestors. */
export const MAX_TAG_LEVELS = 3;

function normalizeTagId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeTagIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.map(normalizeTagId).filter(Boolean)));
}

function normalizeTagIcon(value: unknown): string | undefined {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return undefined;
  // SiYuan's picker returns Unicode code points for native emoji (for example
  // `1f637`); convert those before rendering or persisting the tag.
  if (!raw.includes('.') && !raw.includes('/') && /^[0-9a-fA-F]+(?:-[0-9a-fA-F]+)*$/.test(raw)) {
    try {
      const points = raw.split('-').map(part => Number.parseInt(part, 16));
      if (points.every(Number.isFinite)) return String.fromCodePoint(...points);
    } catch {
      // Keep custom icon values unchanged.
    }
  }
  return raw;
}

function normalizeTaskGroups(input: unknown): TaskGroup[] {
  if (!Array.isArray(input)) return [];
  const normalized: TaskGroup[] = [];

  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const group = raw as Record<string, unknown>;
    const id = normalizeTagId(group.id);
    const name = typeof group.name === 'string' ? group.name.trim() : '';
    if (!id || !name) continue;

    const color = typeof group.color === 'string' ? group.color : undefined;
    const icon = normalizeTagIcon(group.icon);
    const hidden = group.hidden === true;
    const order = typeof group.order === 'number' && Number.isFinite(group.order) ? group.order : undefined;
    const createdAt = typeof group.createdAt === 'string' ? group.createdAt : undefined;
    const updatedAt = typeof group.updatedAt === 'string' ? group.updatedAt : undefined;
    const parentId = normalizeTagId(group.parentId);

    normalized.push({
      id,
      name,
      icon,
      color,
      hidden,
      order,
      createdAt,
      updatedAt
      , parentId: parentId && parentId !== id ? parentId : undefined
    });
  }

  const ids = new Set(normalized.map(group => group.id));
  const byId = new Map(normalized.map(group => [group.id, group]));
  for (const group of normalized) {
    if (!group.parentId || !ids.has(group.parentId)) {
      group.parentId = undefined;
      continue;
    }
    const ancestors = new Set<string>([group.id]);
    let parentId = group.parentId;
    while (parentId) {
      if (ancestors.has(parentId)) {
        group.parentId = undefined;
        break;
      }
      ancestors.add(parentId);
      parentId = byId.get(parentId)?.parentId;
    }
  }
  for (const group of normalized) {
    let depth = 0;
    let parentId = group.parentId;
    const ancestors = new Set<string>([group.id]);
    while (parentId && !ancestors.has(parentId)) {
      ancestors.add(parentId);
      depth += 1;
      if (depth >= MAX_TAG_LEVELS) {
        group.parentId = undefined;
        break;
      }
      parentId = byId.get(parentId)?.parentId;
    }
  }
  return normalized;
}

export async function loadTags(): Promise<Tag[]> {
  const plugin = usePlugin();
  if (!plugin) {
    console.error('[Tags] loadTags: plugin is not initialized');
    return [];
  }

  try {
    return await readPluginStorageData(
      TAGS_STORAGE_READ_CACHE_KEY,
      async () => {
        const raw = await plugin.loadData(TAGS_STORAGE_KEY)
          || await plugin.loadData(LEGACY_TASK_GROUPS_STORAGE_KEY);
        if (!raw) return [];

        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (Array.isArray(parsed)) {
          return normalizeTaskGroups(parsed);
        }

        const storage = parsed as Partial<TaskGroupStorage> | null;
        return storage && Array.isArray(storage.groups)
          ? normalizeTaskGroups(storage.groups)
          : [];
      }
    );
  } catch (error) {
    if (isPluginLifecycleEndedError(error)) return [];
    console.error('[Tags] loadTags: failed to read data', error);
  }

  return [];
}

/** Backward-compatible task-facing alias for the shared tag taxonomy. */
export async function loadTaskGroups(): Promise<TaskGroup[]> {
  return loadTags();
}

export async function saveTags(groups: Tag[]): Promise<void> {
  const plugin = usePlugin();
  if (!plugin) {
    console.error('[Tags] saveTags: plugin is not initialized');
    return;
  }

  const normalizedGroups = normalizeTaskGroups(groups);
  const payload: TaskGroupStorage = {
    version: TAGS_STORAGE_VERSION,
    groups: normalizedGroups,
    updatedAt: new Date().toISOString()
  };

  try {
    await plugin.saveData(TAGS_STORAGE_KEY, payload);
    // Keep the legacy location in sync for existing installations and integrations.
    await plugin.saveData(LEGACY_TASK_GROUPS_STORAGE_KEY, payload);
    updatePluginStorageReadCache(TAGS_STORAGE_READ_CACHE_KEY, normalizedGroups);
  } catch (error) {
    if (isPluginLifecycleEndedError(error)) return;
    console.error('[Tags] saveTags: failed to write data', error);
  }
}

/** Backward-compatible task-facing alias for the shared tag taxonomy. */
export async function saveTaskGroups(groups: TaskGroup[]): Promise<void> {
  return saveTags(groups);
}

export interface TaskQueryScope {
  notebookId?: string;
  documentId?: string;
  includeCompleted?: boolean;
  includeArchived?: boolean;
  archivedOnly?: boolean;
}

export interface TaskStatsSummary {
  totalRows: number;
  topLevelRows: number;
  subtaskRows: number;
  completedRows: number;
  openRows: number;
  archivedRows: number;
  dueTodayRows: number;
  overdueRows: number;
  withDateRows: number;
  byStatus: Record<string, number>;
  byPriority: Record<string, number>;
  elapsedMs: number;
  indexElapsedMs?: number;
  hierarchyElapsedMs?: number;
  pageCount?: number;
  totalScanned?: number;
  partial?: boolean;
  cached?: boolean;
  changedRows?: number;
  incremental?: boolean;
}

type TaskFetchDetailLevel = 'full' | 'light';

/** Maximum rows requested from the kernel task index. Presentation callers
 * may still slice this result locally, but must not force a partial index. */
export const KERNEL_TASK_INDEX_LIMIT = 20000;

type RootTaskMetadataCacheEntry = {
  updatedAt: string;
  icon?: string;
  documentOrderByBlockId: Map<string, number>;
};

export interface TaskRepeatWindow {
  startDate: string;
  endDate: string;
}

export const DEFAULT_TASK_REPEAT_MATERIALIZE_OPTIONS = Object.freeze({
  pastDays: 60,
  futureDays: 120
}) as Readonly<Required<Pick<RepeatMaterializeOptions, 'pastDays' | 'futureDays'>>>;

export function resolveTaskRepeatMaterializeOptions(
  repeatWindow?: TaskRepeatWindow | null
): RepeatMaterializeOptions {
  if (repeatWindow?.startDate && repeatWindow?.endDate) {
    return {
      startDate: repeatWindow.startDate,
      endDate: repeatWindow.endDate
    };
  }

  return {
    pastDays: DEFAULT_TASK_REPEAT_MATERIALIZE_OPTIONS.pastDays,
    futureDays: DEFAULT_TASK_REPEAT_MATERIALIZE_OPTIONS.futureDays
  };
}

export interface TaskFetchOptions {
  useLiveDom?: boolean;
  detailLevel?: TaskFetchDetailLevel;
  forceFresh?: boolean;
  materializeRepeats?: boolean;
  repeatWindow?: TaskRepeatWindow;
  includeRepeatTemplateDate?: boolean;
  constrainBaseTasksToRepeatWindow?: boolean;
  includeCompletedRepeatInstancesByCompletionDate?: boolean;
}

function generateTaskId(): string {
  return `task_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

export class TaskRepository {
  private static memoryCache: {
    tasks: Task[] | null;
    timestamp: number;
    detailLevel: TaskFetchDetailLevel;
  } = { tasks: null, timestamp: 0, detailLevel: 'full' };
  // Keep point lookups O(1) when a full task snapshot is already cached. The
  // previous implementation rebuilt this index for every single-block lookup.
  private static memoryTaskByBlockId = new Map<string, Task>();
  private static blockTasksFetchPromise: {
    promise: Promise<Task[]>;
    detailLevel: TaskFetchDetailLevel;
    useLiveDom: boolean;
  } | null = null;
  private static scopedMemoryCache = new Map<string, {
    tasks: Task[];
    timestamp: number;
    detailLevel: TaskFetchDetailLevel;
  }>();
  private static scopedBlockTasksFetchPromises = new Map<string, {
    promise: Promise<Task[]>;
    detailLevel: TaskFetchDetailLevel;
  }>();
  private static incrementalTaskFetchPromises = new Map<string, Promise<Map<string, Task>>>();
  private static cacheGeneration = 0;
  private static rootTaskMetadataCache = new Map<string, RootTaskMetadataCacheEntry>();
  private static excludedNotebookIds = new Set<string>();
  private static inferredDatePersistingBlockIds = new Set<string>();
  private static autoRecognizeTaskDateEnabled: boolean | null = null;
  private static readonly TASK_DATE_INFER_SESSION_STARTED_AT = Date.now();
  private static readonly TASK_DATE_INFER_SESSION_SKEW_MS = 5000;

  private static setMemoryCache(
    tasks: Task[] | null,
    timestamp: number,
    detailLevel: TaskFetchDetailLevel
  ): void {
    this.memoryCache = { tasks, timestamp, detailLevel };
    this.memoryTaskByBlockId.clear();
    if (!tasks) return;

    for (const task of tasks) {
      if (task.type !== 'block' || !task.blockId) continue;
      const existing = this.memoryTaskByBlockId.get(task.blockId);
      // Virtual repeat instances share their template block ID. Prefer the
      // persisted template for block-ID lookups.
      if (!existing || (existing.isVirtual && !task.isVirtual)) {
        this.memoryTaskByBlockId.set(task.blockId, task);
      }
    }
  }

  private static stripTaskMarker(value: unknown): string {
    const text = typeof value === 'string' ? value : '';
    return text
      .replace(/^\s*[-*+]\s*(?:\{:[^}]*\})?\s*\[[ xX\/\-]\]\s*/, '')
      .replace(/^\s*(?:\{:[^}]*\})?\s*\[[ xX\/\-]\]\s*/, '')
      .replace(/^\s*\[[ xX\/\-]\]\s*/, '')
      .trim();
  }

  private static buildTaskTitleFromBlockText(markdown: unknown, content: unknown): string {
    const markdownText = typeof markdown === 'string' ? markdown : '';
    const firstLine = markdownText
      .split('\n')
      .map(line => line.trim())
      .find(line => line.length > 0) || '';
    const titleFromMarkdown = formatTaskTitleHtml(this.stripTaskMarker(firstLine));
    if (titleFromMarkdown.length > 0) {
      return titleFromMarkdown;
    }

    const contentText = typeof content === 'string' ? content.trim() : '';
    return formatTaskTitleHtml(this.stripTaskMarker(contentText));
  }

  private static buildTaskAttrsFromSqlRow(row: Record<string, any>): Record<string, string> {
    return {
      'custom-task-id': row.custom_task_id,
      'custom-task-priority': row.custom_task_priority,
      'custom-task-status': row.custom_task_status,
      [TASK_STATUS_AUTOMATIC_ATTR]: row.custom_task_status_automatic,
      'custom-task-due-date': row.custom_task_due_date,
      'custom-task-due-time': row.custom_task_due_time,
      'custom-task-start-date': row.custom_task_start_date,
      'custom-task-start-time': row.custom_task_start_time,
      'custom-task-tags': row.custom_task_tags,
      'custom-task-description': row.custom_task_description,
      'custom-task-reminder-type': row.custom_task_reminder_type,
      'custom-task-reminder-custom-time': row.custom_task_reminder_custom_time,
      'custom-task-focus-estimate': row.custom_task_focus_estimate,
      'custom-task-group': row.custom_task_group,
      'custom-task-pinned': row.custom_task_pinned,
      'custom-task-background-color': row.custom_task_background_color,
      'custom-task-urgent': row.custom_task_urgent,
      'custom-task-archived': row.custom_task_archived,
      'custom-task-completed-at': row.custom_task_completed_at,
      'custom-task-archived-at': row.custom_task_archived_at,
      'custom-task-archive-reason': row.custom_task_archive_reason
    };
  }

  private static buildTaskFieldsFromAttrs(
    attrs: Record<string, string>,
    dateRange: Pick<Task, 'dueDate' | 'dueTime' | 'startDate' | 'startTime'>
  ): Pick<Task,
    'priority' | 'pinned' | 'dueDate' | 'dueTime' | 'startDate' | 'startTime' |
    'tags' | 'groupId' | 'description' | 'reminderType' | 'reminderCustomTime' |
    'focusEstimate' | 'backgroundColor' | 'urgent'> {
    const tagState = buildTaskTagState(
      parseTaskTagIdsAttribute(attrs['custom-task-tags']),
      attrs['custom-task-group']
    );

    return {
      priority: attrs['custom-task-priority'] as TaskPriority || 'none',
      pinned: this.parseTaskPinnedFlag(attrs['custom-task-pinned']),
      dueDate: dateRange.dueDate,
      dueTime: attrs['custom-task-due-time'] || dateRange.dueTime,
      startDate: dateRange.startDate,
      startTime: attrs['custom-task-start-time'] || dateRange.startTime,
      tags: tagState.tagIds,
      groupId: tagState.primaryTagId || undefined,
      description: attrs['custom-task-description'] || '',
      reminderType: normalizeTaskReminderType(attrs['custom-task-reminder-type']),
      reminderCustomTime: normalizeTaskReminderCustomTime(attrs['custom-task-reminder-custom-time']),
      focusEstimate: parseTaskFocusEstimate(attrs['custom-task-focus-estimate']),
      backgroundColor: attrs['custom-task-background-color'],
      urgent: attrs['custom-task-urgent'] === 'true'
    };
  }

  private static buildLightTaskFromKernelRow(row: Record<string, any>): Task {
    const attrs = this.buildTaskAttrsFromSqlRow(row);
    const title = this.buildTaskTitleFromBlockText(row.markdown, row.content) || '(untitled)';
    const status = this.parseTaskStatus(attrs, row.markdown || '', null);
    const dateRange = this.resolveTaskDateRange(attrs, title, {
      allowInferFromTitle: false,
      createdAtRaw: row.created
    });
    const taskFields = this.buildTaskFieldsFromAttrs(attrs, dateRange);
    const archived = this.parseTaskArchivedFlag(attrs['custom-task-archived']);

    return {
      id: attrs['custom-task-id'] || `block_${row.id}`,
      type: 'block',
      blockId: row.id,
      rootId: row.root_id,
      title,
      status,
      ...taskFields,
      hPath: row.hpath,
      notebookId: row.box,
      icon: getDefaultDocumentIconValue(),
      archived,
      completedAt: this.resolveTaskCompletedAt(attrs, status, row.updated),
      archivedAt: archived && attrs['custom-task-archived-at'] ? attrs['custom-task-archived-at'] : undefined,
      archiveReason: archived ? this.normalizeTaskArchiveReason(attrs['custom-task-archive-reason']) : undefined,
      createdAt: this.parseBlockDateTime(row.created),
      updatedAt: this.parseBlockDateTime(row.updated)
    };
  }

  private static isKernelSubtaskRow(row: Record<string, any>): boolean {
    return row?.is_subtask === true || row?.is_subtask === 'true' || row?.is_subtask === 1 || Boolean(row?.parent_task_id);
  }

  private static mergeUniqueLightTasks(primaryTasks: Task[], extraTasks: Task[]): Task[] {
    const merged: Task[] = [];
    const seenKeys = new Set<string>();

    for (const task of [...primaryTasks, ...extraTasks]) {
      const key = task.blockId ? `block:${task.blockId}` : `task:${task.id}`;
      if (seenKeys.has(key)) {
        continue;
      }
      seenKeys.add(key);
      merged.push(task);
    }

    return merged;
  }

  private static async getEnabledRepeatTemplateBlockIds(): Promise<string[]> {
    const seriesList = (await loadRepeatSeries()).filter((series) => series.enabled);
    return Array.from(new Set(
      seriesList
        .map((series) => typeof series.templateBlockId === 'string' ? series.templateBlockId.trim() : '')
        .filter((blockId) => blockId.length > 0)
    ));
  }

  static async getKernelLightTasks(
    limit = 200,
    scope?: TaskQueryScope | null,
    options: { force?: boolean } = {}
  ): Promise<{ tasks: Task[]; elapsedMs: number; cached?: boolean; indexElapsedMs?: number; pageCount?: number; partial?: boolean; changedRows?: number; incremental?: boolean }> {
    const startedAt = Date.now();
    const result = await getKernelTaskIndex({
      limit,
      includeCompleted: scope?.includeCompleted,
      includeArchived: scope?.includeArchived,
      archivedOnly: scope?.archivedOnly,
      notebookId: scope?.notebookId,
      excludedNotebookIds: this.getExcludedNotebookIdsSorted(),
      documentId: scope?.documentId,
      force: options.force
    });
    const tasks = result.rows
      .filter(row => !this.isKernelSubtaskRow(row))
      .map(row => this.buildLightTaskFromKernelRow(row));
    return {
      tasks,
      elapsedMs: Date.now() - startedAt,
      cached: result.cached,
      indexElapsedMs: result.indexElapsedMs,
      pageCount: result.pageCount,
      partial: result.partial,
      changedRows: result.changedRows,
      incremental: result.incremental
    };
  }

  static async getKernelLightTasksByBlockIds(
    blockIds: string[],
    scope?: TaskQueryScope | null,
    options: { includeSubtasks?: boolean; attachRepeatMetadata?: boolean } = {}
  ): Promise<{ tasks: Task[]; elapsedMs: number; pageCount?: number; partial?: boolean }> {
    const startedAt = Date.now();
    const result = await getKernelTaskRowsByBlockIds(blockIds, {
      includeCompleted: scope?.includeCompleted,
      includeArchived: scope?.includeArchived,
      archivedOnly: scope?.archivedOnly,
      notebookId: scope?.notebookId,
      excludedNotebookIds: this.getExcludedNotebookIdsSorted(),
      documentId: scope?.documentId,
    });
    const rows = options.includeSubtasks
      ? result.rows
      : result.rows.filter(row => !this.isKernelSubtaskRow(row));
    const tasks = rows.map(row => this.buildLightTaskFromKernelRow(row));
    return {
      tasks: options.attachRepeatMetadata === false
        ? tasks
        : await attachRepeatMetadataToTasks(tasks),
      elapsedMs: Date.now() - startedAt,
      pageCount: result.pageCount,
      partial: result.partial
    };
  }

  static async getKernelLightTasksByDateRange(
    startDate: string,
    endDate: string,
    scope?: TaskQueryScope | null,
    options: { includeSubtasks?: boolean; materializeRepeats?: boolean; force?: boolean } = {}
  ): Promise<{ tasks: Task[]; elapsedMs: number; cached?: boolean; indexElapsedMs?: number; pageCount?: number; partial?: boolean; totalMatched?: number }> {
    const startedAt = Date.now();
    const result = await getKernelTaskRowsByDateRange(startDate, endDate, {
      limit: KERNEL_TASK_INDEX_LIMIT,
      includeCompleted: scope?.includeCompleted,
      includeArchived: scope?.includeArchived,
      archivedOnly: scope?.archivedOnly,
      notebookId: scope?.notebookId,
      excludedNotebookIds: this.getExcludedNotebookIdsSorted(),
      documentId: scope?.documentId,
      includeSubtasks: options.includeSubtasks,
      force: options.force
    });
    const tasks = result.rows.map(row => this.buildLightTaskFromKernelRow(row));
    let tasksForMaterialize = tasks;

    if (options.materializeRepeats !== false) {
      const existingBlockIds = new Set(tasks.map(task => task.blockId).filter((id): id is string => !!id));
      const repeatTemplateBlockIds = (await this.getEnabledRepeatTemplateBlockIds())
        .filter((blockId) => !existingBlockIds.has(blockId));

      if (repeatTemplateBlockIds.length > 0) {
        const templateResult = await this.getKernelLightTasksByBlockIds(
          repeatTemplateBlockIds,
          scope,
          { includeSubtasks: false, attachRepeatMetadata: false }
        );
        tasksForMaterialize = this.mergeUniqueLightTasks(tasks, templateResult.tasks);
      }
    }

    return {
      tasks: options.materializeRepeats === false
        ? tasks
        : await materializeRepeatTasks(tasksForMaterialize, {
            startDate,
            endDate,
            includeTemplateDate: true,
            filterBaseTasksToRange: true
          }),
      elapsedMs: Date.now() - startedAt,
      cached: result.cached,
      indexElapsedMs: result.indexElapsedMs,
      pageCount: result.pageCount,
      partial: result.partial,
      totalMatched: result.totalMatched
    };
  }

  static async getKernelTaskStats(
    scope?: TaskQueryScope | null,
    options: { startDate?: string; endDate?: string; includeSubtasks?: boolean; force?: boolean } = {}
  ): Promise<TaskStatsSummary> {
    return getKernelTaskStats({
      limit: KERNEL_TASK_INDEX_LIMIT,
      includeCompleted: scope?.includeCompleted,
      includeArchived: scope?.includeArchived,
      archivedOnly: scope?.archivedOnly,
      notebookId: scope?.notebookId,
      excludedNotebookIds: this.getExcludedNotebookIdsSorted(),
      documentId: scope?.documentId,
      startDate: options.startDate,
      endDate: options.endDate,
      includeSubtasks: options.includeSubtasks,
      force: options.force
    });
  }

  static async getKernelMaterializedTasks(
    limit = KERNEL_TASK_INDEX_LIMIT,
    scope?: TaskQueryScope | null,
    options: TaskFetchOptions & { force?: boolean; hydrateDocumentMetadata?: boolean } = {}
  ): Promise<{
    tasks: Task[];
    elapsedMs: number;
    cached?: boolean;
    indexElapsedMs?: number;
    changedRows?: number;
    incremental?: boolean;
    partial?: boolean;
  }> {
    const result = await this.getKernelLightTasks(limit, scope, { force: options.force });
    if (options.hydrateDocumentMetadata !== false) {
      const rootIds = Array.from(new Set(
        result.tasks
          .map(task => typeof task.rootId === 'string' ? task.rootId.trim() : '')
          .filter(rootId => rootId.length > 0)
      ));
      if (rootIds.length > 0) {
        const { rootIcons } = await this.resolveRootTaskMetadata(rootIds);
        if (rootIcons.size > 0) {
          result.tasks = result.tasks.map(task => {
            const rootId = typeof task.rootId === 'string' ? task.rootId.trim() : '';
            const icon = rootId ? rootIcons.get(rootId) : '';
            return icon ? { ...task, icon } : task;
          });
        }
      }
    }
    if (options.materializeRepeats === false) {
      return result;
    }

    return {
      ...result,
      tasks: await materializeRepeatTasks(
        result.tasks,
        {
          ...resolveTaskRepeatMaterializeOptions(options.repeatWindow),
          includeTemplateDate: options.includeRepeatTemplateDate === true,
          filterBaseTasksToRange: options.constrainBaseTasksToRepeatWindow === true
        }
      )
    };
  }

  /** Load only tasks that carry reminder metadata for the scheduler. */
  static async getKernelReminderTasks(
    limit = KERNEL_TASK_INDEX_LIMIT,
    scope?: TaskQueryScope | null,
    options: TaskFetchOptions & { force?: boolean } = {}
  ): Promise<{
    tasks: Task[];
    elapsedMs: number;
    cached?: boolean;
    partial?: boolean;
  }> {
    const startedAt = Date.now();
    const result = await getKernelTaskIndex({
      limit,
      includeCompleted: scope?.includeCompleted,
      includeArchived: scope?.includeArchived,
      archivedOnly: scope?.archivedOnly,
      notebookId: scope?.notebookId,
      excludedNotebookIds: this.getExcludedNotebookIdsSorted(),
      documentId: scope?.documentId,
      includeRemindersOnly: true,
      force: options.force
    });
    const tasks = result.rows
      .filter(row => !this.isKernelSubtaskRow(row))
      .map(row => this.buildLightTaskFromKernelRow(row));
    const materialized = options.materializeRepeats === false
      ? tasks
      : await materializeRepeatTasks(tasks, {
          ...resolveTaskRepeatMaterializeOptions(options.repeatWindow),
          includeTemplateDate: options.includeRepeatTemplateDate === true,
          filterBaseTasksToRange: options.constrainBaseTasksToRepeatWindow === true
        });
    return {
      tasks: materialized,
      elapsedMs: Date.now() - startedAt,
      cached: result.cached,
      partial: result.partial
    };
  }

  private static async tryGetKernelLightTasksForFetch(
    useCache: boolean,
    scope: TaskQueryScope | null,
    options: TaskFetchOptions
  ): Promise<Task[] | null> {
    if (this.resolveTaskFetchDetailLevel(options) !== 'light' || options.useLiveDom !== false) {
      return null;
    }

    try {
      const result = await this.getKernelLightTasks(
        KERNEL_TASK_INDEX_LIMIT,
        scope,
        { force: !useCache }
      );
      if (result.partial) {
        return null;
      }
      return result.tasks;
    } catch (error) {
      if (!isKernelRpcUnavailable(error)) {
        console.debug('[TaskRepository] kernel light task fetch skipped', error);
      }
      return null;
    }
  }
  
  private static readonly MEMORY_CACHE_DURATION = 5000; // 5 秒内存缓存
  private static readonly SCOPED_MEMORY_CACHE_DURATION = 60000; // 60 秒筛选范围缓存
  private static readonly SCOPED_CACHE_MAX_ENTRIES = 30;
  private static readonly ROOT_TASK_METADATA_CACHE_MAX_ENTRIES = 500;
  private static readonly TASK_CONTAINER_ATTR = 'custom-task-container';
  private static readonly BLOCK_TASKS_CACHE_STORAGE_KEY = 'pinch:block-tasks-cache';
  private static readonly SETTINGS_LOCAL_STORAGE_KEY = 'siyuan-stand-settings';

  private static loadLocalBlockTasksCache(): any | null {
    try {
      if (typeof localStorage === 'undefined') {
        return null;
      }
      const raw = localStorage.getItem(this.BLOCK_TASKS_CACHE_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (error) {
      console.debug('[TaskRepository] local task cache read skipped', error);
      return null;
    }
  }

  private static saveLocalBlockTasksCache(value: unknown): void {
    try {
      if (typeof localStorage === 'undefined') {
        return;
      }
      localStorage.setItem(this.BLOCK_TASKS_CACHE_STORAGE_KEY, JSON.stringify(value));
    } catch (error) {
      console.debug('[TaskRepository] local task cache write skipped', error);
    }
  }

  private static clearLocalBlockTasksCache(): void {
    try {
      if (typeof localStorage === 'undefined') {
        return;
      }
      localStorage.removeItem(this.BLOCK_TASKS_CACHE_STORAGE_KEY);
    } catch (error) {
      console.debug('[TaskRepository] local task cache clear skipped', error);
    }
  }

  private static resolveAutoRecognizeTaskDateEnabled(): boolean {
    let enabledFromStorage: boolean | null = null;
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(this.SETTINGS_LOCAL_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          const taskManager = parsed && typeof parsed === 'object'
            ? (parsed as { taskManager?: unknown }).taskManager
            : null;
          if (taskManager && typeof taskManager === 'object') {
            const autoRecognizeTaskDate = (taskManager as { autoRecognizeTaskDate?: unknown }).autoRecognizeTaskDate;
            if (typeof autoRecognizeTaskDate === 'boolean') {
              enabledFromStorage = autoRecognizeTaskDate;
            }
          }
        }
      }
    } catch {
      enabledFromStorage = null;
    }

    if (enabledFromStorage !== null) {
      this.autoRecognizeTaskDateEnabled = enabledFromStorage;
      return enabledFromStorage;
    }

    if (typeof this.autoRecognizeTaskDateEnabled === 'boolean') {
      return this.autoRecognizeTaskDateEnabled;
    }

    this.autoRecognizeTaskDateEnabled = false;
    return false;
  }

  static isAutoRecognizeTaskDateEnabled(): boolean {
    return this.resolveAutoRecognizeTaskDateEnabled();
  }

  static setAutoRecognizeTaskDateEnabled(enabled: boolean): void {
    this.autoRecognizeTaskDateEnabled = enabled === true;
  }

  private static getExcludedNotebookIdsSorted(): string[] {
    return Array.from(this.excludedNotebookIds).sort();
  }

  private static buildNotebookScopeSql(alias: string | null = 'b'): string {
    const excludedNotebookIds = this.getExcludedNotebookIdsSorted();
    if (excludedNotebookIds.length === 0) {
      return '';
    }

    const escapedIds = excludedNotebookIds.map(id => `'${this.escapeSqlLiteral(id)}'`).join(',');
    const target = alias ? `${alias}.box` : 'box';
    return ` AND ${target} NOT IN (${escapedIds})`;
  }

  private static normalizeTaskQueryScope(scope?: TaskQueryScope): TaskQueryScope | null {
    if (!scope) return null;
    const notebookId = typeof scope.notebookId === 'string' && scope.notebookId.trim().length > 0
      ? scope.notebookId.trim()
      : undefined;
    const documentId = typeof scope.documentId === 'string' && scope.documentId.trim().length > 0
      ? scope.documentId.trim()
      : undefined;
    const includeCompleted = scope.includeCompleted !== false;
    const archivedOnly = scope.archivedOnly === true;
    const includeArchived = archivedOnly || scope.includeArchived === true;
    if (!notebookId && !documentId && includeCompleted && !includeArchived && !archivedOnly) {
      return null;
    }
    return { notebookId, documentId, includeCompleted, includeArchived, archivedOnly };
  }

  private static buildTaskQueryScopeSql(scope: TaskQueryScope | null, alias: string | null = 'b'): string {
    if (!scope) {
      return '';
    }

    const prefix = alias ? `${alias}.` : '';
    const clauses: string[] = [];
    if (scope.notebookId) {
      clauses.push(`${prefix}box = '${this.escapeSqlLiteral(scope.notebookId)}'`);
    }
    if (scope.documentId) {
      clauses.push(`${prefix}root_id = '${this.escapeSqlLiteral(scope.documentId)}'`);
    }

    if (clauses.length === 0) {
      return '';
    }
    return ` AND ${clauses.join(' AND ')}`;
  }

  private static buildTaskCompletionSql(includeCompleted: boolean | undefined, alias: string | null = 'b'): string {
    const target = alias ? `${alias}.markdown` : 'markdown';
    if (includeCompleted === false) {
      // Open tasks include unchecked and in-progress markers. Abandoned tasks
      // are terminal and therefore excluded alongside completed tasks.
      return ` AND (${target} LIKE '%[ ]%' OR ${target} LIKE '%[/]%')`;
    }
    return ` AND (${target} LIKE '%[ ]%' OR ${target} LIKE '%[/]%' OR ${target} LIKE '%[-]%' OR ${target} LIKE '%[x]%' OR ${target} LIKE '%[X]%')`;
  }

  private static buildTaskArchiveSql(scope: TaskQueryScope | null, alias: string | null = 'b'): string {
    const target = alias ? `${alias}.id` : 'id';
    const archivedValueSql = "('1', 'true', 'TRUE', 'yes', 'YES')";
    if (scope?.archivedOnly) {
      return ` AND EXISTS (
        SELECT 1
        FROM attributes archived_attr
        WHERE archived_attr.block_id = ${target}
          AND archived_attr.name = 'custom-task-archived'
          AND archived_attr.value IN ${archivedValueSql}
      )`;
    }
    if (scope?.includeArchived === true) {
      return '';
    }
    return ` AND NOT EXISTS (
      SELECT 1
      FROM attributes archived_attr
      WHERE archived_attr.block_id = ${target}
        AND archived_attr.name = 'custom-task-archived'
        AND archived_attr.value IN ${archivedValueSql}
    )`;
  }

  private static resolveTaskFetchDetailLevel(options: TaskFetchOptions = {}): TaskFetchDetailLevel {
    return options.detailLevel === 'light' ? 'light' : 'full';
  }

  private static isTaskFetchDetailLevelSatisfied(
    available: TaskFetchDetailLevel,
    requested: TaskFetchDetailLevel
  ): boolean {
    return available === 'full' || available === requested;
  }

  private static buildScopeCacheKey(
    scope: TaskQueryScope | null,
    useLiveDom: boolean = true,
    detailLevel: TaskFetchDetailLevel = 'full'
  ): string {
    const notebookKey = scope?.notebookId || '*';
    const documentKey = scope?.documentId || '*';
    const includeCompletedKey = scope?.includeCompleted === false ? 'open-only' : 'all-status';
    const archiveKey = scope?.archivedOnly
      ? 'archived-only'
      : (scope?.includeArchived === true ? 'include-archived' : 'active-only');
    const excludedKey = this.getExcludedNotebookIdsSorted().join(',');
    const domKey = useLiveDom ? 'live-dom' : 'api-dom-only';
    return `${notebookKey}|${documentKey}|${includeCompletedKey}|${archiveKey}|${excludedKey}|${domKey}|${detailLevel}`;
  }

  private static buildIncrementalTaskFetchKey(
    blockIds: string[],
    scope: TaskQueryScope | null,
    useLiveDom: boolean,
    detailLevel: TaskFetchDetailLevel,
    cacheGeneration: number = this.cacheGeneration
  ): string {
    const blockIdsKey = Array.from(new Set(blockIds)).sort().join(',');
    return `${cacheGeneration}|${this.buildScopeCacheKey(scope, useLiveDom, detailLevel)}|${blockIdsKey}`;
  }

  private static cloneSubtasksForSharedFetch(subtasks?: SubTask[]): SubTask[] | undefined {
    return subtasks?.map(subtask => ({
      ...subtask,
      subtasks: this.cloneSubtasksForSharedFetch(subtask.subtasks)
    }));
  }

  private static cloneTaskMapForSharedFetch(taskMap: Map<string, Task>): Map<string, Task> {
    const cloned = new Map<string, Task>();
    taskMap.forEach((task, blockId) => {
      cloned.set(blockId, {
        ...task,
        tags: Array.isArray(task.tags) ? [...task.tags] : [],
        subtasks: this.cloneSubtasksForSharedFetch(task.subtasks)
      });
    });
    return cloned;
  }

  private static setScopedMemoryCache(
    key: string,
    tasks: Task[],
    detailLevel: TaskFetchDetailLevel
  ): void {
    if (this.scopedMemoryCache.has(key)) {
      this.scopedMemoryCache.delete(key);
    }
    this.scopedMemoryCache.set(key, {
      tasks,
      timestamp: Date.now(),
      detailLevel
    });

    while (this.scopedMemoryCache.size > this.SCOPED_CACHE_MAX_ENTRIES) {
      const oldestKey = this.scopedMemoryCache.keys().next().value;
      if (!oldestKey) break;
      this.scopedMemoryCache.delete(oldestKey);
    }
  }

  private static filterTasksFromBroadCache(tasks: Task[], scope: TaskQueryScope): Task[] | null {
    // The unscoped cache is the active-task dataset. It can safely satisfy a
    // narrower notebook/document request, but never an archived-only or
    // include-archived request.
    if (scope.includeArchived === true || scope.archivedOnly === true) return null;
    return tasks.filter(task => {
      if (scope.includeCompleted === false && isClosedTaskStatus(task.status)) return false;
      if (scope.notebookId && task.notebookId !== scope.notebookId) return false;
      if (scope.documentId && task.rootId !== scope.documentId) return false;
      return true;
    });
  }

  /**
   * Reuse the all-archive snapshot for an active-task request. This is kept
   * separate from the generic memory cache because that cache may itself be
   * an active-only result; the scoped key below proves the source really did
   * include archived rows before we filter them locally.
   */
  private static filterTasksFromAllArchiveSnapshot(
    tasks: Task[],
    scope: TaskQueryScope | null
  ): Task[] | null {
    if (scope?.archivedOnly || scope?.includeArchived === true) return null;
    return tasks.filter(task => {
      if (scope?.includeCompleted === false && isClosedTaskStatus(task.status)) return false;
      if (scope?.notebookId && task.notebookId !== scope.notebookId) return false;
      if (scope?.documentId && task.rootId !== scope.documentId) return false;
      return task.archived !== true;
    });
  }

  private static buildAllArchiveScope(scope: TaskQueryScope | null): TaskQueryScope {
    return {
      includeCompleted: scope?.includeCompleted !== false,
      includeArchived: true,
      notebookId: scope?.notebookId,
      documentId: scope?.documentId
    };
  }

  private static async getTasksFromAllArchiveSnapshot(
    scope: TaskQueryScope | null,
    useLiveDom: boolean,
    detailLevel: TaskFetchDetailLevel,
    useCache: boolean,
    forceFresh: boolean
  ): Promise<Task[] | null> {
    if (!useCache || forceFresh || scope?.archivedOnly || scope?.includeArchived === true) {
      return null;
    }

    const broadKey = this.buildScopeCacheKey(this.buildAllArchiveScope(scope), useLiveDom, detailLevel);
    const now = Date.now();
    const cached = this.scopedMemoryCache.get(broadKey);
    if (
      cached &&
      now - cached.timestamp < this.SCOPED_MEMORY_CACHE_DURATION &&
      this.isTaskFetchDetailLevelSatisfied(cached.detailLevel, detailLevel)
    ) {
      return this.filterTasksFromAllArchiveSnapshot(cached.tasks, scope);
    }

    const inFlight = this.scopedBlockTasksFetchPromises.get(broadKey);
    if (inFlight && this.isTaskFetchDetailLevelSatisfied(inFlight.detailLevel, detailLevel)) {
      const tasks = await inFlight.promise;
      return this.filterTasksFromAllArchiveSnapshot(tasks, scope);
    }
    return null;
  }

  static setExcludedNotebookIds(notebookIds: string[] = []): void {
    const normalized = normalizeNotebookIds(notebookIds, { sort: true });
    const current = this.getExcludedNotebookIdsSorted();
    if (normalized.length === current.length && normalized.every((id, index) => id === current[index])) {
      return;
    }

    this.cacheGeneration += 1;
    this.excludedNotebookIds = new Set(normalized);
    this.setMemoryCache(null, 0, 'full');
    this.blockTasksFetchPromise = null;
    this.scopedMemoryCache.clear();
    this.scopedBlockTasksFetchPromises.clear();
    this.incrementalTaskFetchPromises.clear();
  }

  static getExcludedNotebookIds(): string[] {
    return this.getExcludedNotebookIdsSorted();
  }

  static isNotebookExcluded(notebookId?: string): boolean {
    if (!notebookId) return false;
    return this.excludedNotebookIds.has(notebookId);
  }

  static async filterIncludedBlockIds(blockIds: string[]): Promise<string[]> {
    const normalizedBlockIds = Array.from(
      new Set(blockIds.filter((id): id is string => typeof id === 'string' && id.length > 0))
    );
    if (normalizedBlockIds.length === 0 || this.excludedNotebookIds.size === 0) {
      return normalizedBlockIds;
    }

    try {
      const idsClause = normalizedBlockIds.map(id => `'${this.escapeSqlLiteral(id)}'`).join(',');
      const rows = await sql(`
        SELECT id, box
        FROM blocks
        WHERE id IN (${idsClause})
      `) as Array<{ id?: string; box?: string }>;

      const notebookByBlockId = new Map<string, string>();
      rows?.forEach((row) => {
        if (typeof row?.id === 'string' && typeof row?.box === 'string') {
          notebookByBlockId.set(row.id, row.box);
        }
      });

      return normalizedBlockIds.filter((blockId) => {
        const notebookId = notebookByBlockId.get(blockId);
        if (!notebookId) return true;
        return !this.excludedNotebookIds.has(notebookId);
      });
    } catch (error) {
      handleError('Failed to filter block IDs from excluded notebooks', error, { blockIds: normalizedBlockIds });
      return normalizedBlockIds;
    }
  }

  static async isBlockInExcludedNotebook(blockId: string): Promise<boolean> {
    if (typeof blockId !== 'string' || blockId.length === 0 || this.excludedNotebookIds.size === 0) {
      return false;
    }

    try {
      const escapedId = this.escapeSqlLiteral(blockId);
      const rows = await sql(`
        SELECT box
        FROM blocks
        WHERE id = '${escapedId}'
        LIMIT 1
      `) as Array<{ box?: string }>;
      const notebookId = rows?.[0]?.box;
      return typeof notebookId === 'string' && this.excludedNotebookIds.has(notebookId);
    } catch (error) {
      handleError('Failed to check whether blockId belongs to an excluded notebook', error, { blockId });
      return false;
    }
  }

  private static parseBlockDateTime(value: string | number | undefined): string {
    try {
      if (value === null || value === undefined || value === '') return '';
      const raw = String(value);
      if (/^\d{14}$/.test(raw)) {
        const year = Number(raw.slice(0, 4));
        const month = Number(raw.slice(4, 6)) - 1;
        const day = Number(raw.slice(6, 8));
        const hour = Number(raw.slice(8, 10));
        const minute = Number(raw.slice(10, 12));
        const second = Number(raw.slice(12, 14));
        return new Date(year, month, day, hour, minute, second).toISOString();
      }
      const date = new Date(raw);
      if (Number.isNaN(date.getTime())) return '';
      return date.toISOString();
    } catch {
      return '';
    }
  }

  private static resolveTaskCompletedAt(
    attrs: Record<string, string>,
    status: TaskStatus,
    fallbackRaw?: string | number
  ): string | undefined {
    const completedAtRaw = (attrs[TASK_COMPLETED_AT_ATTR] || '')
      .split(',')
      .map(item => item.trim())
      .filter(item => item.length > 0)
      .pop() || '';
    const completedAt = this.parseBlockDateTime(completedAtRaw);
    if (completedAt) {
      return completedAt;
    }
    if (status !== 'completed') {
      return undefined;
    }
    const fallback = this.parseBlockDateTime(fallbackRaw);
    return fallback || undefined;
  }

  private static getTaskDateParserLocale(): string {
    const siyuan = window.siyuan as any;
    return siyuan?.config?.appearance?.lang
      || siyuan?.config?.lang
      || (typeof navigator !== 'undefined' ? navigator.language : 'zh_CN');
  }

  private static getTaskDateRecognitionKeywords(): TaskDateKeywordConfig | undefined {
    try {
      if (typeof localStorage === 'undefined') {
        return undefined;
      }
      const raw = localStorage.getItem(this.SETTINGS_LOCAL_STORAGE_KEY);
      if (!raw) {
        return undefined;
      }
      const parsed = JSON.parse(raw);
      const taskManager = parsed && typeof parsed === 'object'
        ? (parsed as { taskManager?: unknown }).taskManager
        : null;
      if (!taskManager || typeof taskManager !== 'object') {
        return undefined;
      }
      const keywords = (taskManager as { dateRecognitionKeywords?: unknown }).dateRecognitionKeywords;
      return keywords && typeof keywords === 'object'
        ? keywords as TaskDateKeywordConfig
        : undefined;
    } catch {
      return undefined;
    }
  }

  private static extractDateFromTaskTitle(title: string, now: Date = new Date()): string | null {
    return inferLocalizedTaskDateFromText(title, {
      now,
      locale: this.getTaskDateParserLocale(),
      keywords: this.getTaskDateRecognitionKeywords()
    });
  }

  private static extractDateRangeFromTaskTitle(title: string, now: Date = new Date()): InferredTaskDateRange | null {
    return inferTaskDateRangeFromText(title, {
      now,
      locale: this.getTaskDateParserLocale(),
      keywords: this.getTaskDateRecognitionKeywords()
    });
  }

  private static normalizeTaskTitleText(title: string): string | null {
    if (!title) return null;
    return title
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&#(\d+);/g, (_, code) => {
        const parsed = Number(code);
        return Number.isNaN(parsed) ? '' : String.fromCharCode(parsed);
      })
      .trim();
  }

  private static extractDateFromTaskText(title: string): string | null {
    const plainTitle = this.normalizeTaskTitleText(title);
    if (!plainTitle) return null;
    return this.extractDateFromTaskTitle(plainTitle);
  }

  private static extractDateRangeFromTaskText(title: string): InferredTaskDateRange | null {
    const plainTitle = this.normalizeTaskTitleText(title);
    if (!plainTitle) return null;
    return this.extractDateRangeFromTaskTitle(plainTitle);
  }

  static inferTaskDateFromText(title: string): string | null {
    return this.extractDateFromTaskText(title);
  }

  static inferTaskDateRangeFromText(title: string): InferredTaskDateRange | null {
    return this.extractDateRangeFromTaskText(title);
  }

  static async recognizeDatesForUndatedTasks(): Promise<{
    scanned: number;
    recognized: number;
    updated: number;
    failed: number;
  }> {
    const tasks = await this.getBlockTasks(false, undefined, { useLiveDom: false });
    const undatedTasks = tasks.filter((task) => {
      if (task.type !== 'block' || !task.blockId) {
        return false;
      }
      const startDate = typeof task.startDate === 'string' ? task.startDate.trim() : '';
      const dueDate = typeof task.dueDate === 'string' ? task.dueDate.trim() : '';
      return !startDate && !dueDate;
    });

    if (undatedTasks.length === 0) {
      return { scanned: 0, recognized: 0, updated: 0, failed: 0 };
    }

    let recognized = 0;
    let updated = 0;
    let failed = 0;
    let cursor = 0;
    const workerCount = Math.min(8, undatedTasks.length);

    const worker = async (): Promise<void> => {
      while (cursor < undatedTasks.length) {
        const currentIndex = cursor;
        cursor += 1;
        const currentTask = undatedTasks[currentIndex];
        if (!currentTask?.blockId) {
          continue;
        }

        const inferredDateRange = this.extractDateRangeFromTaskText(currentTask.title || '');
        if (!inferredDateRange?.startDate && !inferredDateRange?.dueDate) {
          continue;
        }

        recognized += 1;
        try {
          const attrsToPersist: Record<string, string> = {};
          if (inferredDateRange.startDate) {
            attrsToPersist['custom-task-start-date'] = inferredDateRange.startDate;
          }
          if (inferredDateRange.startTime) {
            attrsToPersist['custom-task-start-time'] = inferredDateRange.startTime;
          }
          if (inferredDateRange.dueDate) {
            attrsToPersist['custom-task-due-date'] = inferredDateRange.dueDate;
          }
          if (inferredDateRange.dueTime) {
            attrsToPersist['custom-task-due-time'] = inferredDateRange.dueTime;
          }
          await setBlockAttrs(currentTask.blockId, attrsToPersist);
          updated += 1;
        } catch (error) {
          failed += 1;
          handleError('Failed to recognize and persist task dates globally', error, {
            blockId: currentTask.blockId,
            taskId: currentTask.id
          });
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    if (updated > 0) {
      await this.clearCache();
    }

    return {
      scanned: undatedTasks.length,
      recognized,
      updated,
      failed
    };
  }

  private static resolveTaskDateRange(
    attrs: Record<string, string>,
    title: string,
    options: {
      allowInferFromTitle?: boolean;
      createdAtRaw?: string | number;
    } = {}
  ): { startDate?: string; dueDate?: string; startTime?: string; dueTime?: string; inferredFromTitle: boolean } {
    const startDate = (attrs['custom-task-start-date'] || '').trim();
    const dueDate = (attrs['custom-task-due-date'] || '').trim();
    if (startDate || dueDate) {
      return {
        startDate: startDate || undefined,
        dueDate: dueDate || undefined,
        inferredFromTitle: false
      };
    }

    const shouldInferFromTitle = options.allowInferFromTitle === true
      && this.isAutoRecognizeTaskDateEnabled()
      && this.isNewlyCreatedTaskBlock(options.createdAtRaw);
    if (!shouldInferFromTitle) {
      return { inferredFromTitle: false };
    }

    const inferredDateRange = this.extractDateRangeFromTaskText(title);
    if (!inferredDateRange?.startDate && !inferredDateRange?.dueDate) {
      return { inferredFromTitle: false };
    }

    return {
      startDate: inferredDateRange.startDate,
      dueDate: inferredDateRange.dueDate,
      startTime: inferredDateRange.startTime,
      dueTime: inferredDateRange.dueTime,
      inferredFromTitle: true
    };
  }

  private static isNewlyCreatedTaskBlock(createdAtRaw?: string | number): boolean {
    if (createdAtRaw === null || createdAtRaw === undefined || createdAtRaw === '') {
      return false;
    }
    const createdAtIso = this.parseBlockDateTime(createdAtRaw);
    if (!createdAtIso) {
      return false;
    }
    const createdAtTs = new Date(createdAtIso).getTime();
    if (Number.isNaN(createdAtTs)) {
      return false;
    }
    return createdAtTs >= (this.TASK_DATE_INFER_SESSION_STARTED_AT - this.TASK_DATE_INFER_SESSION_SKEW_MS);
  }

  private static queuePersistInferredTaskDate(
    blockId: string,
    dateRange: { startDate?: string; dueDate?: string; startTime?: string; dueTime?: string; inferredFromTitle: boolean }
  ): void {
    if (!dateRange.inferredFromTitle) return;
    const normalizedBlockId = typeof blockId === 'string' ? blockId.trim() : '';
    if (!normalizedBlockId) return;

    const attrsToPersist: Record<string, string> = {};
    if (dateRange.startDate) {
      attrsToPersist['custom-task-start-date'] = dateRange.startDate;
    }
    if (dateRange.startTime) {
      attrsToPersist['custom-task-start-time'] = dateRange.startTime;
    }
    if (dateRange.dueDate) {
      attrsToPersist['custom-task-due-date'] = dateRange.dueDate;
    }
    if (dateRange.dueTime) {
      attrsToPersist['custom-task-due-time'] = dateRange.dueTime;
    }
    if (Object.keys(attrsToPersist).length === 0) return;
    if (this.inferredDatePersistingBlockIds.has(normalizedBlockId)) return;

    this.inferredDatePersistingBlockIds.add(normalizedBlockId);
    void setBlockAttrs(normalizedBlockId, attrsToPersist)
      .catch((error) => {
        handleError('Failed to persist inferred task dates', error, { blockId: normalizedBlockId, attrs: attrsToPersist });
      })
      .finally(() => {
        this.inferredDatePersistingBlockIds.delete(normalizedBlockId);
      });
  }

  private static parseTaskStatus(
    attrs: Record<string, string>,
    markdown: string,
    completedByDOM: boolean | null,
    markerFromDOM: string | null = null
  ): TaskStatus {
    const attrStatus = attrs['custom-task-status'] as TaskStatus | undefined;
    const hasValidAttrStatus = !!(attrStatus && isKnownTaskStatus(attrStatus));
    const markdownMatch = markdown?.match(/\[(x|X| |\/|-)\]/);
    const markdownMarker = markdownMatch ? markdownMatch[1] : null;
    const effectiveMarker = markerFromDOM !== null ? markerFromDOM : markdownMarker;
    const markerStatus = taskMarkerToStatus(effectiveMarker);
    const markdownCompleted = markerStatus === null ? null : markerStatus === 'completed';
    const automatic = this.parseTaskBooleanFlag(attrs[TASK_STATUS_AUTOMATIC_ATTR]);

    // Native Siyuan markers carry more information than the legacy checkbox
    // icon. Honour the explicit in-progress/abandoned markers before applying
    // custom attribute or automatic-date fallbacks.
    if (markerStatus === 'in-progress' || markerStatus === 'cancelled') {
      return markerStatus;
    }

    // Completed signals from DOM/Markdown are authoritative.
    if (completedByDOM === true || markdownCompleted === true) {
      return attrStatus === 'cancelled' ? 'cancelled' : (hasValidAttrStatus && isClosedTaskStatus(attrStatus) ? attrStatus : 'completed');
    }

    if (completedByDOM === false || markdownCompleted === false) {
      if (attrStatus === 'cancelled') return 'cancelled';
      if (automatic) {
        return getAutomaticScheduledTaskStatus({
          startDate: attrs['custom-task-start-date'],
          startTime: attrs['custom-task-start-time'],
          dueDate: attrs['custom-task-due-date'],
          dueTime: attrs['custom-task-due-time']
        });
      }
      if (hasValidAttrStatus && !isClosedTaskStatus(attrStatus)) {
        return attrStatus!;
      }
      return 'pending';
    }

    if (hasValidAttrStatus) {
      if (automatic && !isClosedTaskStatus(attrStatus)) {
        return getAutomaticScheduledTaskStatus({
          startDate: attrs['custom-task-start-date'],
          startTime: attrs['custom-task-start-time'],
          dueDate: attrs['custom-task-due-date'],
          dueTime: attrs['custom-task-due-time']
        });
      }
      return attrStatus!;
    }

    return 'pending';
  }

  private static parseTaskBooleanFlag(value: string | undefined): boolean {
    if (typeof value !== 'string' || value.length === 0) {
      return false;
    }
    const tokens = value
      .split(',')
      .map(item => item.trim().toLowerCase())
      .filter(item => item.length > 0);
    if (tokens.length === 0) {
      return false;
    }
    return tokens.some(token => token === '1' || token === 'true' || token === 'yes');
  }

  private static parseTaskPinnedFlag(value: string | undefined): boolean {
    return this.parseTaskBooleanFlag(value);
  }

  private static parseTaskArchivedFlag(value: string | undefined): boolean {
    return this.parseTaskBooleanFlag(value);
  }

  private static normalizeTaskBlockSort(value: unknown): string | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    const normalized = String(value).trim();
    return normalized.length > 0 ? normalized : undefined;
  }

  private static setRootTaskMetadataCacheEntry(rootId: string, entry: RootTaskMetadataCacheEntry): void {
    if (!rootId) {
      return;
    }
    if (this.rootTaskMetadataCache.has(rootId)) {
      this.rootTaskMetadataCache.delete(rootId);
    }
    this.rootTaskMetadataCache.set(rootId, entry);

    while (this.rootTaskMetadataCache.size > this.ROOT_TASK_METADATA_CACHE_MAX_ENTRIES) {
      const oldestKey = this.rootTaskMetadataCache.keys().next().value;
      if (!oldestKey) {
        break;
      }
      this.rootTaskMetadataCache.delete(oldestKey);
    }
  }

  private static buildTaskDocumentOrderFromDom(
    dom: string,
    parser: DOMParser
  ): Map<string, number> {
    const orderMap = new Map<string, number>();
    if (typeof dom !== 'string' || dom.trim().length === 0) {
      return orderMap;
    }

    const doc = parser.parseFromString(dom, 'text/html');
    let order = 0;
    const taskItems = doc.querySelectorAll('[data-type="NodeListItem"][data-subtype="t"][data-node-id]');
    taskItems.forEach((item) => {
      const blockId = item.getAttribute('data-node-id');
      if (!blockId || orderMap.has(blockId)) {
        return;
      }
      const hasTaskAction = item.querySelector('.protyle-action--task');
      if (!hasTaskAction) {
        return;
      }
      orderMap.set(blockId, order);
      order += 1;
    });

    return orderMap;
  }

  private static async loadRootBlockRows(rootIds: string[]): Promise<Map<string, Record<string, unknown>>> {
    const rootRowsById = new Map<string, Record<string, unknown>>();
    const uniqueRootIds = Array.from(new Set(rootIds.filter(id => typeof id === 'string' && id.length > 0)));
    if (uniqueRootIds.length === 0) {
      return rootRowsById;
    }

    try {
      const rootIdSql = uniqueRootIds
        .map(id => `'${this.escapeSqlLiteral(id)}'`)
        .join(',');
      const rootRows = await sql(`
        SELECT *
        FROM blocks
        WHERE id IN (${rootIdSql})
      `) as Array<Record<string, unknown>>;
      for (const row of rootRows) {
        const rootId = typeof row?.id === 'string' ? row.id : '';
        if (rootId) {
          rootRowsById.set(rootId, row);
        }
      }
    } catch (error) {
      console.warn('[TaskRepository] Failed to read document block metadata', error);
    }

    return rootRowsById;
  }

  private static async resolveRootTaskMetadata(
    rootIds: string[],
    preloadedDomMap?: Map<string, BlockDOMResponse>
  ): Promise<{
    documentOrderByBlockId: Map<string, number>;
    rootIcons: Map<string, string>;
  }> {
    const documentOrderByBlockId = new Map<string, number>();
    const rootIcons = new Map<string, string>();
    const uniqueRootIds = Array.from(new Set(rootIds.filter(id => typeof id === 'string' && id.length > 0)));
    if (uniqueRootIds.length === 0) {
      return { documentOrderByBlockId, rootIcons };
    }

    const rootRowsById = await this.loadRootBlockRows(uniqueRootIds);
    const staleRootIds: string[] = [];

    for (const rootId of uniqueRootIds) {
      const rootRow = rootRowsById.get(rootId);
      const updatedAt = typeof rootRow?.updated === 'string' ? rootRow.updated : '';
      const cachedEntry = this.rootTaskMetadataCache.get(rootId);
      if (cachedEntry && cachedEntry.updatedAt === updatedAt) {
        if (cachedEntry.icon) {
          rootIcons.set(rootId, cachedEntry.icon);
        }
        cachedEntry.documentOrderByBlockId.forEach((order, blockId) => {
          documentOrderByBlockId.set(blockId, order);
        });
        this.setRootTaskMetadataCacheEntry(rootId, cachedEntry);
        continue;
      }
      if (cachedEntry) {
        this.rootTaskMetadataCache.delete(rootId);
      }
      staleRootIds.push(rootId);
    }

    if (staleRootIds.length === 0) {
      return { documentOrderByBlockId, rootIcons };
    }

    try {
      const rootAttrsMap = await getBlockAttrsBatch(staleRootIds);
      rootAttrsMap.forEach((attrs, rootId) => {
        const icon = normalizeDocumentIconValue(attrs?.icon);
        if (icon) {
          rootIcons.set(rootId, icon);
        }
      });
    } catch (error) {
      console.warn('[TaskRepository] Failed to read document attribute icons, will try block attrs or DOM icons', error);
    }

    for (const rootId of staleRootIds) {
      if (rootIcons.has(rootId)) {
        continue;
      }
      const iconFromRoot = extractDocumentIconFromBlockRow(rootRowsById.get(rootId) || {});
      if (iconFromRoot) {
        rootIcons.set(rootId, iconFromRoot);
      }
    }

    let fetchedDomMap = preloadedDomMap;
    if (!fetchedDomMap) {
      try {
        fetchedDomMap = await getBlockDOMBatch(staleRootIds);
      } catch (error) {
        console.warn('[TaskRepository] Failed to read document DOM, falling back to default sorting', error);
        fetchedDomMap = new Map<string, BlockDOMResponse>();
      }
    }
    const domMap = fetchedDomMap || new Map<string, BlockDOMResponse>();

    const parser = new DOMParser();
    for (const rootId of staleRootIds) {
      const rootRow = rootRowsById.get(rootId);
      const updatedAt = typeof rootRow?.updated === 'string' ? rootRow.updated : '';
      const dom = domMap.get(rootId)?.dom;
      if (rootIcons.has(rootId) === false) {
        const iconFromDom = extractDocumentIconFromDom(dom);
        if (iconFromDom) {
          rootIcons.set(rootId, iconFromDom);
        }
      }
      if (!dom) {
        continue;
      }

      const rootOrderMap = this.buildTaskDocumentOrderFromDom(dom, parser);
      rootOrderMap.forEach((order, blockId) => {
        documentOrderByBlockId.set(blockId, order);
      });
      this.setRootTaskMetadataCacheEntry(rootId, {
        updatedAt,
        icon: rootIcons.get(rootId),
        documentOrderByBlockId: rootOrderMap
      });
    }

    return { documentOrderByBlockId, rootIcons };
  }

  private static normalizeTaskArchiveReason(value: string | undefined): 'manual' | 'auto' | undefined {
    if (typeof value !== 'string' || value.length === 0) {
      return undefined;
    }
    const normalized = value
      .split(',')
      .map(item => item.trim().toLowerCase())
      .filter(item => item.length > 0);
    if (normalized.length === 0) {
      return undefined;
    }
    for (let i = normalized.length - 1; i >= 0; i -= 1) {
      const item = normalized[i];
      if (item === 'manual' || item === 'auto') {
        return item;
      }
    }
    return undefined;
  }

  private static getOwnTaskParagraph(root: Element | null, ownerId?: string): Element | null {
    if (!root) return null;
    const ownerListItem = root.getAttribute('data-type') === 'NodeListItem'
      ? root
      : root.closest('[data-type="NodeListItem"]');
    const resolvedOwnerId = ownerId
      || ownerListItem?.getAttribute('data-node-id')
      || root.getAttribute('data-node-id')
      || '';
    const paragraphs: Element[] = [];
    if (root.getAttribute('data-type') === 'NodeParagraph') {
      paragraphs.push(root);
    }
    paragraphs.push(...Array.from(root.querySelectorAll('[data-type="NodeParagraph"]')));
    for (const paragraph of paragraphs) {
      const paragraphOwner = paragraph.closest('[data-type="NodeListItem"]');
      if (resolvedOwnerId) {
        if (paragraphOwner?.getAttribute('data-node-id') === resolvedOwnerId) {
          return paragraph;
        }
      } else if (!ownerListItem || paragraphOwner === ownerListItem) {
        return paragraph;
      }
    }
    return null;
  }

  private static getTaskTitleHtmlFromElement(root: Element | null, ownerId?: string): string {
    const paragraph = this.getOwnTaskParagraph(root, ownerId);
    const editable = paragraph?.querySelector('[contenteditable="true"]');
    const source = editable || paragraph;
    if (!source) return '';

    const clone = source.cloneNode(true) as Element;
    clone.querySelectorAll('.list, [data-type="NodeList"], ul, ol, [data-type="NodeListItem"], .li, .protyle-action--task').forEach((node) => {
      node.remove();
    });
    return clone.innerHTML || '';
  }

  private static getTaskActionElement(root: Element | null, ownerId?: string): Element | null {
    if (!root) return null;

    const matchesOwner = (action: Element): boolean => {
      if (!ownerId) return true;
      const owner = action.closest('[data-node-id]');
      return owner?.getAttribute('data-node-id') === ownerId;
    };

    if (root.classList.contains('protyle-action--task') && matchesOwner(root)) {
      return root;
    }

    const actions = root.querySelectorAll('.protyle-action--task');
    for (const action of actions) {
      if (matchesOwner(action)) {
        return action;
      }
    }

    const fallback = root.closest('.protyle-task')?.querySelector('.protyle-action--task');
    if (fallback && matchesOwner(fallback)) {
      return fallback;
    }

    return null;
  }

  private static getTaskMarkerFromElement(root: Element | null, ownerId?: string): string | null {
    if (!root) return null;
    const ownerElement = root.getAttribute('data-type') === 'NodeListItem'
      ? root
      : (root.closest('[data-type="NodeListItem"]') || root);
    const nativeMarker = ownerElement.getAttribute('data-task');
    if (nativeMarker !== null) return normalizeSiyuanTaskMarker(nativeMarker);

    const action = this.getTaskActionElement(ownerElement, ownerId);
    if (!action) return null;
    const svg = action.querySelector('use');
    const href = svg?.getAttribute('xlink:href') || svg?.getAttribute('href') || '';
    if (!href) return null;
    return href === '#iconCheck' ? 'x' : ' ';
  }

  private static parseSubtasksFromParsedDoc(doc: Document, parentBlockId: string): SubTask[] {
    const cleanHtmlStyle = (html: string) => html.replace(/\{:\s*[^}]*\}/g, '');

    const parseSubtaskList = (listElement: Element): SubTask[] => {
      const listItems = Array.from(listElement.children).filter((child): child is Element =>
        child instanceof Element && child.getAttribute('data-type') === 'NodeListItem'
      );

      const result: SubTask[] = [];
      for (const item of listItems) {
        const nodeId = item.getAttribute('data-node-id');
        if (!nodeId || nodeId === parentBlockId) continue;

        const marker = this.getTaskMarkerFromElement(item, nodeId);
        if (marker === null) continue;
        const status = taskMarkerToStatus(marker) || 'pending';
        const completed = status === 'completed';

        const titleHtml = TaskRepository.getTaskTitleHtmlFromElement(item, nodeId);
        const title = cleanHtmlStyle(titleHtml) || 'Untitled';

        const directList = item.querySelector(':scope > .list');
        const nested = directList ? parseSubtaskList(directList) : [];

        result.push({
          id: `block_${nodeId}`,
          type: 'block',
          title,
          status,
          completed,
          priority: 'none',
          tags: [],
          blockId: nodeId,
          nodeId,
          rootId: '',
          createdAt: '',
          updatedAt: '',
          subtasks: nested.length > 0 ? nested : undefined
        });
      }

      return result;
    };

    const parentNode =
      doc.querySelector(`[data-node-id="${parentBlockId}"][data-type="NodeListItem"]`) ||
      doc.querySelector(`[data-node-id="${parentBlockId}"]`);
    if (!parentNode) return [];
    const rootList = parentNode.querySelector(':scope > .list') || parentNode.querySelector('.list');
    if (!rootList) return [];
    return parseSubtaskList(rootList);
  }

  private static escapeSqlLiteral(value: string): string {
    return escapeSqlLiteral(value);
  }

  private static async resolveTaskContainerListId(rootId: string): Promise<string | null> {
    const escapedRootId = this.escapeSqlLiteral(rootId);
    try {
      const rows = await sql(`
        SELECT b.id
        FROM blocks b
        LEFT JOIN attributes a ON b.id = a.block_id
        WHERE b.root_id = '${escapedRootId}'
          AND b.parent_id = '${escapedRootId}'
          AND b.type = 'l'
          AND b.subtype = 't'
          AND a.name = '${this.TASK_CONTAINER_ATTR}'
          AND a.value = '1'
        ORDER BY b.created ASC
        LIMIT 1
      `);
      if (rows && rows.length > 0) {
        return rows[0].id as string;
      }
    } catch {
    }

    try {
      const rows = await sql(`
        SELECT l.id
        FROM blocks i
        JOIN blocks l ON i.parent_id = l.id
        WHERE i.root_id = '${escapedRootId}'
          AND i.type IN ('i', 'p')
          AND i.subtype = 't'
          AND l.type = 'l'
          AND l.subtype = 't'
          AND l.parent_id = '${escapedRootId}'
        ORDER BY i.created DESC
        LIMIT 1
      `);
      if (rows && rows.length > 0) {
        return rows[0].id as string;
      }
    } catch {
    }

    return null;
  }

  private static async markTaskContainerList(listId: string, rootId: string): Promise<void> {
    const normalized = typeof listId === 'string' ? listId.trim() : '';
    if (!normalized) return;
    const escapedRootId = this.escapeSqlLiteral(rootId);
    const escapedListId = this.escapeSqlLiteral(normalized);
    try {
      const rows = await sql(`
        SELECT id
        FROM blocks
        WHERE id = '${escapedListId}'
          AND parent_id = '${escapedRootId}'
          AND type = 'l'
          AND subtype = 't'
        LIMIT 1
      `);
      if (!rows || rows.length === 0) {
        return;
      }
    } catch {
      return;
    }
    try {
      await setBlockAttrs(normalized, { [this.TASK_CONTAINER_ATTR]: '1' });
    } catch {
    }
  }

  private static async resolveBlockIdByTaskId(taskId: string): Promise<string | null> {
    const normalizedTaskId = typeof taskId === 'string' ? taskId.trim() : '';
    if (!normalizedTaskId) return null;

    if (normalizedTaskId.startsWith('block_') && normalizedTaskId.length > 6) {
      return normalizedTaskId.slice(6);
    }

    const escapedTaskId = this.escapeSqlLiteral(normalizedTaskId);

    try {
      const attrRows = await sql(`
        SELECT block_id
        FROM attributes
        WHERE name = 'custom-task-id'
          AND value = '${escapedTaskId}'
        LIMIT 1
      `) as Array<{ block_id?: string }>;

      const blockIdByAttr = attrRows?.[0]?.block_id;
      if (typeof blockIdByAttr === 'string' && blockIdByAttr.length > 0) {
        return blockIdByAttr;
      }

      const blockRows = await sql(`
        SELECT id
        FROM blocks
        WHERE id = '${escapedTaskId}'
        LIMIT 1
      `) as Array<{ id?: string }>;

      const blockIdById = blockRows?.[0]?.id;
      if (typeof blockIdById === 'string' && blockIdById.length > 0) {
        return blockIdById;
      }
    } catch (error) {
      handleError('Failed to resolve blockId from taskId', error, { taskId: normalizedTaskId });
    }

    return null;
  }

  /**
   * Resolve the block that owns a task structurally.
   *
   * Older task data can keep `custom-task-id` on the paragraph inside a task
   * list item. Attribute updates may use that paragraph, but moving it would
   * detach only the paragraph and leave the list item behind. Some kernels
   * react to that invalid tree transition by rebuilding the document (and, in
   * affected versions, reloading the client). Always move the owning list item
   * instead.
   */
  private static async resolveStructuralTaskBlockId(blockId: string): Promise<string> {
    const normalizedBlockId = typeof blockId === 'string' ? blockId.trim() : '';
    if (!normalizedBlockId) return '';

    try {
      const rows = await sql(`
        SELECT id, parent_id, type
        FROM blocks
        WHERE id = '${this.escapeSqlLiteral(normalizedBlockId)}'
        LIMIT 1
      `) as Array<{ id?: string; parent_id?: string; type?: string }>;
      const row = rows?.[0];
      if (!row) return normalizedBlockId;
      if (String(row.type || '').toLowerCase() === 'i') return normalizedBlockId;

      const parentId = typeof row.parent_id === 'string' ? row.parent_id.trim() : '';
      if (!parentId) return normalizedBlockId;
      const parentRows = await sql(`
        SELECT id, type
        FROM blocks
        WHERE id = '${this.escapeSqlLiteral(parentId)}'
        LIMIT 1
      `) as Array<{ id?: string; type?: string }>;
      return String(parentRows?.[0]?.type || '').toLowerCase() === 'i'
        ? parentId
        : normalizedBlockId;
    } catch {
      return normalizedBlockId;
    }
  }

  private static generateStructuralBlockId(): string {
    const now = new Date();
    const stamp = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
      String(now.getHours()).padStart(2, '0'),
      String(now.getMinutes()).padStart(2, '0'),
      String(now.getSeconds()).padStart(2, '0')
    ].join('');
    return `${stamp}-${Math.random().toString(36).slice(2, 9).padEnd(7, '0')}`;
  }

  private static async getFreshBlockDom(blockId: string): Promise<string> {
    const normalizedBlockId = typeof blockId === 'string' ? blockId.trim() : '';
    if (!normalizedBlockId) return '';
    try {
      // Structural moves must not reuse the short DOM cache. A cached DOM can
      // outlive an index rebuild and recreate a block in the wrong document.
      const response = await request<BlockDOMResponse>('/api/block/getBlockDOM', { id: normalizedBlockId });
      return typeof response?.dom === 'string' ? response.dom.trim() : '';
    } catch {
      return '';
    }
  }

  private static async resolveSafeTaskContainerList(
    rootId: string
  ): Promise<{ listId: string; previousId: string } | null> {
    const normalizedRootId = typeof rootId === 'string' ? rootId.trim() : '';
    if (!normalizedRootId) return null;

    try {
      const rows = await sql(`
        SELECT l.id,
          MAX(CASE
            WHEN a.name = '${this.TASK_CONTAINER_ATTR}' AND a.value = '1' THEN 1
            ELSE 0
          END) AS marked
        FROM blocks l
        LEFT JOIN attributes a ON a.block_id = l.id
        WHERE l.root_id = '${this.escapeSqlLiteral(normalizedRootId)}'
          AND l.parent_id = '${this.escapeSqlLiteral(normalizedRootId)}'
          AND l.type = 'l'
          AND l.subtype = 't'
        GROUP BY l.id
        ORDER BY marked DESC, l.sort ASC, l.created ASC
        LIMIT 32
      `) as Array<{ id?: string }>;

      for (const row of rows || []) {
        const listId = typeof row?.id === 'string' ? row.id.trim() : '';
        if (!listId) continue;
        const rawDom = await this.getFreshBlockDom(listId);
        if (!rawDom) continue;
        const parsed = new DOMParser().parseFromString(rawDom, 'text/html');
        const list = parsed.querySelector(`[data-node-id="${listId}"][data-type="NodeList"]`);
        if (!list) continue;
        const itemIds = Array.from(list.children)
          .filter(child => child instanceof Element && child.getAttribute('data-type') === 'NodeListItem')
          .map(child => child.getAttribute('data-node-id')?.trim() || '')
          .filter(Boolean);
        // Never merge into an empty indexed list. Empty lists are precisely
        // the transient/stale containers that made moveBlock reload 3.8.x.
        if (itemIds.length === 0) continue;
        return { listId, previousId: itemIds[itemIds.length - 1] };
      }
    } catch {
      // Fall through to a fresh list under the document root.
    }
    return null;
  }

  private static async moveTaskItemIntoExistingList(
    blockId: string,
    listId: string,
    previousId: string
  ): Promise<void> {
    const sourceDom = await this.getFreshBlockDom(blockId);
    if (!sourceDom || !sourceDom.includes(`data-node-id="${blockId}"`)) {
      throw new Error(translate('api.errors.moveTaskNotFound', 'Could not find the task block to move'));
    }

    await request('/api/transactions', {
      reqId: Date.now(),
      transactions: [{ doOperations: [
        { action: 'delete', id: blockId },
        {
          action: 'insert',
          id: blockId,
          parentID: listId,
          ...(previousId ? { previousID: previousId } : {}),
          data: sourceDom
        }
      ] }]
    });
    try { await request('/api/sqlite/flushTransaction', {}); } catch { /* older kernels */ }
    invalidateBlockDOMCache();
  }

  /**
   * Atomically reparent a task item by recreating it with the same block ID in
   * a fresh task list. This is the proven path used by cross-document nesting
   * and deliberately avoids `/api/block/moveBlock`, whose behaviour depends on
   * stale/empty list containers in SiYuan 3.8.x.
   */
  private static async moveTaskItemIntoFreshList(
    blockId: string,
    targetParentId: string,
    previousId = ''
  ): Promise<string> {
    const sourceDom = await this.getFreshBlockDom(blockId);
    if (!sourceDom || !sourceDom.includes(`data-node-id="${blockId}"`)) {
      throw new Error(translate('api.errors.moveTaskNotFound', 'Could not find the task block to move'));
    }

    const listId = this.generateStructuralBlockId();
    const listDom = `<div data-subtype="t" data-node-id="${listId}" data-type="NodeList" class="list" updated="${listId}">${sourceDom}<div class="protyle-attr" contenteditable="false">&ZeroWidthSpace;</div></div>`;
    await request('/api/transactions', {
      reqId: Date.now(),
      transactions: [{ doOperations: [
        { action: 'delete', id: blockId },
        {
          action: 'insert',
          id: listId,
          parentID: targetParentId,
          ...(previousId ? { previousID: previousId } : {}),
          data: listDom
        }
      ] }]
    });
    try { await request('/api/sqlite/flushTransaction', {}); } catch { /* older kernels */ }
    invalidateBlockDOMCache();
    return listId;
  }

  private static setSubtaskCompletion(subtasks: SubTask[] | undefined, subtaskId: string, completed: boolean): boolean {
    if (!Array.isArray(subtasks) || subtasks.length === 0) return false;

    for (const subtask of subtasks) {
      if (subtask.id === subtaskId) {
        if (subtask.completed !== completed) {
          subtask.completed = completed;
        }
        return true;
      }

      if (this.setSubtaskCompletion(subtask.subtasks, subtaskId, completed)) {
        return true;
      }
    }

    return false;
  }

  static async getAllTasks(
    useCache: boolean = true,
    scope?: TaskQueryScope,
    options: TaskFetchOptions = {}
  ): Promise<Task[]> {
    const blockTasks = await this.getBlockTasks(useCache, scope, options);
    if (options.materializeRepeats === false) {
      return blockTasks;
    }
    return materializeRepeatTasks(blockTasks, {
      ...resolveTaskRepeatMaterializeOptions(options.repeatWindow),
      includeTemplateDate: options.includeRepeatTemplateDate === true,
      filterBaseTasksToRange: options.constrainBaseTasksToRepeatWindow === true,
      includeCompletedOutsideRange: options.includeCompletedRepeatInstancesByCompletionDate === true
    });
  }

  private static async getCachedBlockTasks(): Promise<Task[] | null> {
    const now = Date.now();

    if (
      this.memoryCache.tasks &&
      now - this.memoryCache.timestamp < this.MEMORY_CACHE_DURATION
    ) {
      return this.memoryCache.tasks;
    }

    const cachedData = this.loadLocalBlockTasksCache();
    if (!cachedData) {
      return null;
    }

    const data = typeof cachedData === 'string' ? JSON.parse(cachedData) : cachedData;
    if (!data?.tasks || !data?.updatedAt) {
      return null;
    }

    const cacheAge = now - new Date(data.updatedAt).getTime();
    if (cacheAge >= TASK_CONFIG.CACHE_DURATION || data.version !== TASK_CONFIG.CACHE_VERSION) {
      return null;
    }

    const cachedExcludedNotebookIds = normalizeNotebookIds(
      Array.isArray(data.excludedNotebookIds) ? data.excludedNotebookIds : [],
      { sort: true }
    );
    const currentExcludedNotebookIds = this.getExcludedNotebookIdsSorted();
    const isScopeMatched =
      cachedExcludedNotebookIds.length === currentExcludedNotebookIds.length &&
      cachedExcludedNotebookIds.every((id, index) => id === currentExcludedNotebookIds[index]);
    if (!isScopeMatched) {
      return null;
    }

    const tasks = data.tasks.map((t: Task) => ({
      ...t,
      icon: unicodeToEmoji(t.icon),
      completedAt: t.completedAt || (isCompletedTaskStatus(t.status) ? this.parseBlockDateTime(t.updatedAt) || undefined : undefined)
    }));

    this.setMemoryCache(tasks, now, 'full');
    return tasks;
  }

  static async getCachedTasksOnly(options: TaskFetchOptions = {}): Promise<Task[]> {
    const cachedBlockTasks = await this.getCachedBlockTasks();
    if (!cachedBlockTasks) {
      return [];
    }
    if (options.materializeRepeats === false) {
      return cachedBlockTasks;
    }

    return materializeRepeatTasks(cachedBlockTasks, {
      ...resolveTaskRepeatMaterializeOptions(options.repeatWindow),
      includeTemplateDate: options.includeRepeatTemplateDate === true,
      filterBaseTasksToRange: options.constrainBaseTasksToRepeatWindow === true
    });
  }
  
  static async getBlockTasks(
    useCache: boolean = true,
    scope?: TaskQueryScope,
    options: TaskFetchOptions = {}
  ): Promise<Task[]> {
    const normalizedScope = this.normalizeTaskQueryScope(scope);
    const useLiveDom = options.useLiveDom !== false;
    const detailLevel = this.resolveTaskFetchDetailLevel(options);
    const isScopedQuery = !!normalizedScope;
    const now = Date.now();
    const cacheGeneration = this.cacheGeneration;

    if (useCache && options.forceFresh !== true) {
      const archiveSnapshotTasks = await this.getTasksFromAllArchiveSnapshot(
        normalizedScope,
        useLiveDom,
        detailLevel,
        useCache,
        false
      );
      if (archiveSnapshotTasks) {
        return archiveSnapshotTasks;
      }
    }

    // 1. 内存缓存
    if (!isScopedQuery && useCache && this.memoryCache.tasks &&
      now - this.memoryCache.timestamp < this.MEMORY_CACHE_DURATION &&
      this.isTaskFetchDetailLevelSatisfied(this.memoryCache.detailLevel, detailLevel)) {
      return this.memoryCache.tasks;
    }
    
    // 2. 磁盘缓存
    if (!isScopedQuery && useCache) {
      const cachedTasks = await this.getCachedBlockTasks();
      if (cachedTasks && this.isTaskFetchDetailLevelSatisfied(this.memoryCache.detailLevel, detailLevel)) {
        return cachedTasks;
      }
    }

    if (isScopedQuery) {
      const scopedCacheKey = this.buildScopeCacheKey(normalizedScope, useLiveDom, detailLevel);
      if (useCache && options.forceFresh !== true) {
        const scopedCached = this.scopedMemoryCache.get(scopedCacheKey);
        if (
          scopedCached &&
          now - scopedCached.timestamp < this.SCOPED_MEMORY_CACHE_DURATION &&
          this.isTaskFetchDetailLevelSatisfied(scopedCached.detailLevel, detailLevel)
        ) {
          return scopedCached.tasks;
        }
      }

      if (
        useCache && options.forceFresh !== true &&
        this.memoryCache.tasks &&
        now - this.memoryCache.timestamp < this.MEMORY_CACHE_DURATION &&
        this.isTaskFetchDetailLevelSatisfied(this.memoryCache.detailLevel, detailLevel)
      ) {
        const filtered = this.filterTasksFromBroadCache(this.memoryCache.tasks, normalizedScope!);
        if (filtered) {
          this.setScopedMemoryCache(scopedCacheKey, filtered, this.memoryCache.detailLevel);
          return filtered;
        }
      }

      if (
        options.forceFresh !== true &&
        this.blockTasksFetchPromise &&
        this.isTaskFetchDetailLevelSatisfied(this.blockTasksFetchPromise.detailLevel, detailLevel) &&
        (!useLiveDom || this.blockTasksFetchPromise.useLiveDom)
      ) {
        const broadTasks = await this.blockTasksFetchPromise.promise;
        const filtered = this.filterTasksFromBroadCache(broadTasks, normalizedScope!);
        if (filtered) {
          if (useCache && cacheGeneration === this.cacheGeneration) {
            this.setScopedMemoryCache(scopedCacheKey, filtered, this.blockTasksFetchPromise?.detailLevel || detailLevel);
          }
          return filtered;
        }
      }

      const scopedInFlight = this.scopedBlockTasksFetchPromises.get(scopedCacheKey);
      if (scopedInFlight && this.isTaskFetchDetailLevelSatisfied(scopedInFlight.detailLevel, detailLevel)) {
        return scopedInFlight.promise;
      }

      const scopedFetchPromise = (async () => {
        const kernelTasks = await this.tryGetKernelLightTasksForFetch(useCache, normalizedScope, options);
        const tasks = kernelTasks ?? await this.fetchBlockTasks(normalizedScope, useLiveDom, detailLevel);
        if (useCache && cacheGeneration === this.cacheGeneration) {
          this.setScopedMemoryCache(scopedCacheKey, tasks, detailLevel);
        }
        return tasks;
      })();
      this.scopedBlockTasksFetchPromises.set(scopedCacheKey, {
        promise: scopedFetchPromise,
        detailLevel
      });

      try {
        return await scopedFetchPromise;
      } finally {
        if (this.scopedBlockTasksFetchPromises.get(scopedCacheKey)?.promise === scopedFetchPromise) {
          this.scopedBlockTasksFetchPromises.delete(scopedCacheKey);
        }
      }
    }

    // 3. 全量查询并回写缓存（in-flight 去重，避免并发全量扫描）
    if (
      this.blockTasksFetchPromise &&
      this.isTaskFetchDetailLevelSatisfied(this.blockTasksFetchPromise.detailLevel, detailLevel)
    ) {
      return this.blockTasksFetchPromise.promise;
    }

    const globalFetchPromise = (async () => {
      const kernelTasks = await this.tryGetKernelLightTasksForFetch(useCache, null, options);
      const tasks = kernelTasks ?? await this.fetchBlockTasks(null, useLiveDom, detailLevel);
      if (cacheGeneration !== this.cacheGeneration) {
        return tasks;
      }
      if (detailLevel === 'full') {
        await this.saveBlockTasksCache(tasks);
      } else {
        this.setMemoryCache(tasks, Date.now(), detailLevel);
      }
      return tasks;
    })();
    this.blockTasksFetchPromise = {
      promise: globalFetchPromise,
      detailLevel,
      useLiveDom
    };

    try {
      return await globalFetchPromise;
    } finally {
      if (this.blockTasksFetchPromise?.promise === globalFetchPromise) {
        this.blockTasksFetchPromise = null;
      }
    }
  }

  private static async fetchBlockTasksByIds(
    blockIds: string[],
    scope: TaskQueryScope | null = null,
    useLiveDom: boolean = true
  ): Promise<Map<string, Task>> {
    const uniqueIds = Array.from(new Set(blockIds.filter(id => typeof id === 'string' && id.length > 0)));
    if (uniqueIds.length === 0) return new Map();

    try {
      const idsClause = uniqueIds.map(id => `'${id}'`).join(',');
      const rows = await sql(`
        SELECT b.id, b.content, b.box, b.hpath, b.sort, b.updated, b.created, b.markdown, b.parent_id, b.root_id, b.type, b.subtype, b.memo,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-id' THEN a.value END) as custom_task_id,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-priority' THEN a.value END) as custom_task_priority,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-status' THEN a.value END) as custom_task_status,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-status-automatic' THEN a.value END) as custom_task_status_automatic,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-due-date' THEN a.value END) as custom_task_due_date,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-due-time' THEN a.value END) as custom_task_due_time,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-start-date' THEN a.value END) as custom_task_start_date,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-start-time' THEN a.value END) as custom_task_start_time,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-tags' THEN a.value END) as custom_task_tags,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-description' THEN a.value END) as custom_task_description,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-reminder-type' THEN a.value END) as custom_task_reminder_type,
                GROUP_CONCAT(CASE WHEN a.name = 'custom-task-reminder-custom-time' THEN a.value END) as custom_task_reminder_custom_time,
                GROUP_CONCAT(CASE WHEN a.name = 'custom-task-focus-estimate' THEN a.value END) as custom_task_focus_estimate,
                GROUP_CONCAT(CASE WHEN a.name = 'custom-task-group' THEN a.value END) as custom_task_group,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-pinned' THEN a.value END) as custom_task_pinned,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-background-color' THEN a.value END) as custom_task_background_color,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-urgent' THEN a.value END) as custom_task_urgent,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-archived' THEN a.value END) as custom_task_archived,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-completed-at' THEN a.value END) as custom_task_completed_at,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-archived-at' THEN a.value END) as custom_task_archived_at,
               GROUP_CONCAT(CASE WHEN a.name = 'custom-task-archive-reason' THEN a.value END) as custom_task_archive_reason
         FROM blocks b
         LEFT JOIN attributes a ON b.id = a.block_id
          AND a.name IN ('custom-task-id', 'custom-task-priority', 'custom-task-status', 'custom-task-status-automatic', 'custom-task-due-date', 'custom-task-due-time', 'custom-task-start-date', 'custom-task-start-time', 'custom-task-tags', 'custom-task-description', 'custom-task-reminder-type', 'custom-task-reminder-custom-time', 'custom-task-focus-estimate', 'custom-task-group', 'custom-task-pinned', 'custom-task-background-color', 'custom-task-urgent', 'custom-task-archived', 'custom-task-completed-at', 'custom-task-archived-at', 'custom-task-archive-reason')
        WHERE b.id IN (${idsClause})
          ${this.buildNotebookScopeSql('b')}
          ${this.buildTaskQueryScopeSql(scope, 'b')}
          AND (b.type = 'i' OR b.type = 'p')
          AND b.subtype = 't'
          ${this.buildTaskCompletionSql(scope?.includeCompleted, 'b')}
          ${this.buildTaskArchiveSql(scope, 'b')}
        GROUP BY b.id, b.content, b.box, b.hpath, b.sort, b.updated, b.created, b.markdown, b.parent_id, b.root_id, b.type, b.subtype, b.memo
      `) as any[];

      if (!rows || rows.length === 0) {
        return new Map();
      }

      const rootIds = Array.from(new Set(rows.map(row => row.root_id).filter((id): id is string => !!id)));
      const {
        documentOrderByBlockId,
        rootIcons
      } = await this.resolveRootTaskMetadata(rootIds);

      const domMap = await getBlockDOMBatch(rows.map(row => row.id));
      const protyleElement = useLiveDom ? document.querySelector('.protyle') : null;
      const result = new Map<string, Task>();
      const parser = new DOMParser();

      for (const row of rows) {
        const attrs = this.buildTaskAttrsFromSqlRow(row);

        const dom = domMap.get(row.id);
        if (!dom?.dom) continue;

        const doc = parser.parseFromString(dom.dom, 'text/html');
        const parentListItem =
          doc.querySelector(`[data-node-id="${row.id}"][data-type="NodeListItem"]`) ||
          doc.querySelector(`[data-node-id="${row.id}"]`);
        const titleFromBlockText = this.buildTaskTitleFromBlockText(row.markdown, row.content);
        const titleFromApi = this.getTaskTitleHtmlFromElement(parentListItem, row.id);

        let title = titleFromApi || titleFromBlockText;
        let completedByDOM: boolean | null = null;
        let markerFromDOM: string | null = null;
        if (useLiveDom) {
          const currentElement =
            protyleElement?.querySelector(`[data-node-id="${row.id}"][data-type="NodeListItem"]`)
            || protyleElement?.querySelector(`[data-node-id="${row.id}"]`)
            || document.querySelector(`[data-node-id="${row.id}"][data-type="NodeListItem"]`)
            || document.querySelector(`[data-node-id="${row.id}"]`);
          const currentTitle = this.getTaskTitleHtmlFromElement(currentElement || null, row.id);
          title = currentTitle || titleFromBlockText || titleFromApi;

          markerFromDOM = this.getTaskMarkerFromElement(currentElement, row.id);
          const markerStatus = taskMarkerToStatus(markerFromDOM);
          completedByDOM = markerStatus === null ? null : markerStatus === 'completed';
        }
        const status = this.parseTaskStatus(attrs, row.markdown || '', completedByDOM, markerFromDOM);
        const archived = this.parseTaskArchivedFlag(attrs['custom-task-archived']);
        const archivedAtRaw = (attrs['custom-task-archived-at'] || '')
          .split(',')
          .map(item => item.trim())
          .filter(item => item.length > 0)
          .pop() || '';
        const archiveReason = this.normalizeTaskArchiveReason(attrs['custom-task-archive-reason']);

        const subtasks = this.parseSubtasksFromParsedDoc(doc, row.id);
        const dateRange = this.resolveTaskDateRange(attrs, title, {
          allowInferFromTitle: true,
          createdAtRaw: row.created
        });
        const taskFields = this.buildTaskFieldsFromAttrs(attrs, dateRange);
        this.queuePersistInferredTaskDate(row.id, dateRange);

        result.set(row.id, {
          id: attrs['custom-task-id'] || `block_${row.id}`,
          type: 'block',
          blockId: row.id,
          blockSort: this.normalizeTaskBlockSort(row.sort),
          documentOrder: documentOrderByBlockId.get(row.id),
          rootId: row.root_id,
          title,
          status,
          ...taskFields,
          hPath: row.hpath,
          notebookId: row.box,
          icon: row.root_id ? (rootIcons.get(row.root_id) || getDefaultDocumentIconValue()) : getDefaultDocumentIconValue(),
          subtasks: subtasks.length > 0 ? subtasks : undefined,
          archived,
          completedAt: this.resolveTaskCompletedAt(attrs, status, row.updated),
          archivedAt: archived && archivedAtRaw ? archivedAtRaw : undefined,
          archiveReason: archived ? archiveReason : undefined,
          createdAt: this.parseBlockDateTime(row.created),
          updatedAt: this.parseBlockDateTime(row.updated)
        });
      }

      return result;
    } catch (error) {
      handleError('Failed to query tasks incrementally by blockId', error, { blockIds: uniqueIds });
      return new Map();
    }
  }
  
  private static async fetchBlockTasks(
    scope: TaskQueryScope | null = null,
    useLiveDom: boolean = true,
    detailLevel: TaskFetchDetailLevel = 'full'
  ): Promise<Task[]> {
    const tasks: Task[] = [];
    const BATCH_SIZE = TASK_CONFIG.BATCH_SIZE;
    const shouldFilterTopLevelCompleted = !useLiveDom && scope?.includeCompleted === false;
    // The live-DOM path is used by incremental refreshes. It must retain the
    // same complete child-task metadata as the SQL path; otherwise an
    // attribute update replaces a rich subtask with title/completion only.
    const shouldBuildNestedSubtasks = detailLevel === 'full';
    
    try {
      const completionSqlForTree = useLiveDom
        ? this.buildTaskCompletionSql(scope?.includeCompleted, 'b')
        : '';

      const taskBlocks: SiyuanBlock[] = [];
      const pageSize = TASK_CONFIG.SQL_PAGE_SIZE;
      const maxScan = TASK_CONFIG.MAX_SQL_SCAN;

      let scanned = 0;
      let cursorId: string | null = null;
      while (scanned < maxScan) {
        const remaining = maxScan - scanned;
        const limit = Math.min(pageSize, remaining);
        const cursorClause = cursorId
          ? `AND b.id > '${this.escapeSqlLiteral(cursorId)}'`
          : '';

        const page = await sql(`
          SELECT b.id, b.content, b.box, b.hpath, b.sort, b.updated, b.created, b.markdown, b.parent_id, b.root_id, b.type, b.subtype, b.memo,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-id' THEN a.value END) as custom_task_id,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-priority' THEN a.value END) as custom_task_priority,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-status' THEN a.value END) as custom_task_status,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-status-automatic' THEN a.value END) as custom_task_status_automatic,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-due-date' THEN a.value END) as custom_task_due_date,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-due-time' THEN a.value END) as custom_task_due_time,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-start-date' THEN a.value END) as custom_task_start_date,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-start-time' THEN a.value END) as custom_task_start_time,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-tags' THEN a.value END) as custom_task_tags,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-description' THEN a.value END) as custom_task_description,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-reminder-type' THEN a.value END) as custom_task_reminder_type,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-reminder-custom-time' THEN a.value END) as custom_task_reminder_custom_time,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-focus-estimate' THEN a.value END) as custom_task_focus_estimate,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-group' THEN a.value END) as custom_task_group,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-pinned' THEN a.value END) as custom_task_pinned,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-background-color' THEN a.value END) as custom_task_background_color,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-urgent' THEN a.value END) as custom_task_urgent,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-archived' THEN a.value END) as custom_task_archived,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-completed-at' THEN a.value END) as custom_task_completed_at,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-archived-at' THEN a.value END) as custom_task_archived_at,
                 GROUP_CONCAT(CASE WHEN a.name = 'custom-task-archive-reason' THEN a.value END) as custom_task_archive_reason
          FROM blocks b
          LEFT JOIN attributes a ON b.id = a.block_id
            AND a.name IN ('custom-task-id', 'custom-task-priority', 'custom-task-status', 'custom-task-status-automatic', 'custom-task-due-date', 'custom-task-due-time', 'custom-task-start-date', 'custom-task-start-time', 'custom-task-tags', 'custom-task-description', 'custom-task-reminder-type', 'custom-task-reminder-custom-time', 'custom-task-focus-estimate', 'custom-task-group', 'custom-task-pinned', 'custom-task-background-color', 'custom-task-urgent', 'custom-task-archived', 'custom-task-completed-at', 'custom-task-archived-at', 'custom-task-archive-reason')
          WHERE (b.type = 'i' OR b.type = 'p')
            ${this.buildNotebookScopeSql('b')}
            ${this.buildTaskQueryScopeSql(scope, 'b')}
            AND b.subtype = 't'
            ${completionSqlForTree}
            ${this.buildTaskArchiveSql(scope, 'b')}
            ${cursorClause}
          GROUP BY b.id, b.content, b.box, b.hpath, b.sort, b.updated, b.created, b.markdown, b.parent_id, b.root_id, b.type, b.subtype, b.memo
          ORDER BY b.id
          LIMIT ${limit}
        `) as any[];

        if (!Array.isArray(page) || page.length === 0) {
          break;
        }

        taskBlocks.push(...(page as SiyuanBlock[]));
        scanned += page.length;

        const lastId = page[page.length - 1]?.id;
        if (typeof lastId !== 'string' || lastId.length === 0) {
          break;
        }
        cursorId = lastId;

      }

      if (taskBlocks.length >= maxScan) {
        console.warn('[TaskRepository] Task scan limit reached; some tasks may still be unloaded', {
          scanned: taskBlocks.length,
          maxScan
        });
      }

      const allBlocks = taskBlocks;
      const rootIdSet = new Set<string>();

      allBlocks.forEach((block: SiyuanBlock) => {
        if (block.root_id) {
          rootIdSet.add(block.root_id);
        }
      });
      
      const processedIds = new Set<string>();
      const allBlockIds = new Set(allBlocks.map(b => b.id));
      const ancestorParentById = new Map<string, string>();

      allBlocks.forEach((block) => {
        const parentId = block.parent_id || '';
        ancestorParentById.set(block.id, parentId);
        cacheTaskParent(block.id, parentId);
      });

      const fetchParentRowsByIds = async (ids: string[]): Promise<Array<{ id: string; parent_id: string }>> => {
        const uniqueIds = Array.from(new Set(ids.filter(id => typeof id === 'string' && id.length > 0)));
        if (uniqueIds.length === 0) {
          return [];
        }
        const parentById = new Map<string, string>();
        const uncachedIds: string[] = [];

        for (const id of uniqueIds) {
          const cachedParentId = taskParentCache.get(id);
          if (cachedParentId !== undefined) {
            parentById.set(id, cachedParentId);
          } else {
            uncachedIds.push(id);
          }
        }

        if (uncachedIds.length > 0) {
          const parentCacheGeneration = taskParentCacheGeneration;
          const idsClause = uncachedIds
            .map(id => `'${this.escapeSqlLiteral(id)}'`)
            .join(',');
          const rows = await sql(`
            SELECT id, parent_id
            FROM blocks
            WHERE id IN (${idsClause})
          `) as Array<{ id?: string; parent_id?: string }>;
          const fetchedParentById = new Map<string, string>();

          if (Array.isArray(rows)) {
            rows.forEach((row) => {
              if (typeof row?.id !== 'string' || row.id.length === 0) return;
              fetchedParentById.set(
                row.id,
                typeof row.parent_id === 'string' ? row.parent_id : ''
              );
            });
          }

          // A missing row is a deleted or unavailable ancestor. Splitting the
          // same incomplete batch recursively cannot recover it, but it can
          // turn one sparse lookup into hundreds of SQL requests.
          uncachedIds.forEach((id) => {
            const parentId = fetchedParentById.get(id) || '';
            cacheTaskParent(id, parentId, parentCacheGeneration);
            parentById.set(id, parentId);
          });
        }

        return uniqueIds.map(id => ({
          id,
          parent_id: parentById.get(id) || ''
        }));
      };

      let ancestorLookupIds = Array.from(
        new Set(allBlocks.map(block => block.parent_id || '').filter(id => id.length > 0))
      );
      for (let depth = 0; depth < TASK_CONFIG.MAX_SUBTASK_DEPTH && ancestorLookupIds.length > 0; depth++) {
        const nextLookupIds = new Set<string>();
        for (let i = 0; i < ancestorLookupIds.length; i += TASK_CONFIG.PARENT_LOOKUP_BATCH_SIZE) {
          const batchIds = ancestorLookupIds
            .slice(i, i + TASK_CONFIG.PARENT_LOOKUP_BATCH_SIZE)
            .filter(id => !ancestorParentById.has(id));
          if (batchIds.length === 0) continue;

          const parentRows = await fetchParentRowsByIds(batchIds);
          parentRows.forEach((row) => {
            ancestorParentById.set(row.id, row.parent_id);
            if (row.parent_id && !ancestorParentById.has(row.parent_id)) {
              nextLookupIds.add(row.parent_id);
            }
          });
        }
        ancestorLookupIds = Array.from(nextLookupIds);
      }

      const resolveNearestTaskParentId = (block: SiyuanBlock): string | null => {
        let currentParentId = block.parent_id || '';
        const visited = new Set<string>([block.id]);
        let depth = 0;

        while (currentParentId && !visited.has(currentParentId) && depth < TASK_CONFIG.MAX_SUBTASK_DEPTH) {
          if (allBlockIds.has(currentParentId)) {
            return currentParentId;
          }

          visited.add(currentParentId);
          currentParentId = ancestorParentById.get(currentParentId) || '';
          depth++;
        }

        return null;
      };

      const subtaskIds = new Set<string>();

      for (const block of allBlocks) {
        const parentTaskId = resolveNearestTaskParentId(block);
        if (parentTaskId && parentTaskId !== block.id) {
          subtaskIds.add(block.id);
        }
      }
      
      const parentBlocks = allBlocks.filter(b => {
        if (subtaskIds.has(b.id)) return false;
        
        if (b.type === 'p') return true;
        
        const hasNoParent = !b.parent_id || b.parent_id === '';
        const parentNotFound = !allBlockIds.has(b.parent_id);
        const isSelfParent = b.parent_id === b.id;
        const isParent = hasNoParent || parentNotFound || isSelfParent;
        
        return isParent;
      });
      
      const protyleElement = useLiveDom ? document.querySelector('.protyle') : null;
      
      const blockAttrsMap = new Map<string, any>();
      taskBlocks.forEach((block: any) => {
        blockAttrsMap.set(block.id, this.buildTaskAttrsFromSqlRow(block));
      });
      
      const rootIds = detailLevel === 'full' ? Array.from(rootIdSet) : [];
      const {
        documentOrderByBlockId,
        rootIcons
      } = detailLevel === 'full'
        ? await this.resolveRootTaskMetadata(rootIds)
        : {
          documentOrderByBlockId: new Map<string, number>(),
          rootIcons: new Map<string, string>()
        };
      const taskBlockById = new Map<string, SiyuanBlock>();
      const subtaskChildIdsByParentTask = new Map<string, string[]>();
      const sqlSubtasksMemo = new Map<string, SubTask[]>();

      allBlocks.forEach((block) => {
        taskBlockById.set(block.id, block);
      });

      const buildFastTitleFromBlock = (block: SiyuanBlock): string => {
        return this.buildTaskTitleFromBlockText(block.markdown, block.content);
      };

      const appendSubtaskChild = (parentTaskId: string, childTaskId: string): void => {
        const existing = subtaskChildIdsByParentTask.get(parentTaskId) || [];
        if (!existing.includes(childTaskId)) {
          existing.push(childTaskId);
          subtaskChildIdsByParentTask.set(parentTaskId, existing);
        }
      };

      const compareBlockOrder = (leftId: string, rightId: string): number => {
        const left = taskBlockById.get(leftId);
        const right = taskBlockById.get(rightId);
        if (!left && !right) return leftId.localeCompare(rightId);
        if (!left) return 1;
        if (!right) return -1;

        const leftSortRaw = left.sort;
        const rightSortRaw = right.sort;
        const leftSort = leftSortRaw === undefined || leftSortRaw === null ? '' : String(leftSortRaw).trim();
        const rightSort = rightSortRaw === undefined || rightSortRaw === null ? '' : String(rightSortRaw).trim();

        if (leftSort && rightSort && leftSort !== rightSort) {
          const leftDigits = /^\d+$/.test(leftSort);
          const rightDigits = /^\d+$/.test(rightSort);
          if (leftDigits && rightDigits) {
            if (leftSort.length !== rightSort.length) {
              return leftSort.length - rightSort.length;
            }
            return leftSort < rightSort ? -1 : 1;
          }
          return leftSort.localeCompare(rightSort);
        }

        if (left.created && right.created && left.created !== right.created) {
          return left.created.localeCompare(right.created);
        }
        return left.id.localeCompare(right.id);
      };

      const parser = new DOMParser();
      if (shouldBuildNestedSubtasks) {
        for (const block of allBlocks) {
          const parentTaskId = resolveNearestTaskParentId(block);
          if (parentTaskId && parentTaskId !== block.id) {
            appendSubtaskChild(parentTaskId, block.id);
          }
        }

        const domChildOrderByParentTask = new Map<string, string[]>();
        const parentTaskIdsNeedDomOrder = Array.from(subtaskChildIdsByParentTask.entries())
          .filter(([, childIds]) => childIds.length > 1)
          .map(([parentTaskId]) => parentTaskId);

        const shouldAlignSubtaskOrder = parentTaskIdsNeedDomOrder.length > 0
          && parentTaskIdsNeedDomOrder.length <= TASK_CONFIG.MAX_DOM_ORDER_SYNC;
        if (shouldAlignSubtaskOrder) {
          try {
            const domMap = await getBlockDOMBatch(parentTaskIdsNeedDomOrder);
            for (const parentTaskId of parentTaskIdsNeedDomOrder) {
              const dom = domMap.get(parentTaskId)?.dom;
              if (!dom) continue;
              const doc = parser.parseFromString(dom, 'text/html');
              const directSubtasks = this.parseSubtasksFromParsedDoc(doc, parentTaskId);
              const directChildIds = directSubtasks
                .map(subtask => subtask.nodeId)
                .filter((nodeId): nodeId is string => typeof nodeId === 'string' && nodeId.length > 0);
              if (directChildIds.length > 0) {
                domChildOrderByParentTask.set(parentTaskId, directChildIds);
              }
            }
          } catch (error) {
            console.warn('[TaskRepository] Failed to align subtask order with fast-path DOM, falling back to SQL sorting', error);
          }
        }

        for (const [parentTaskId, childIds] of subtaskChildIdsByParentTask.entries()) {
          const domChildOrder = domChildOrderByParentTask.get(parentTaskId) || [];
          const domOrderIndex = new Map<string, number>();
          domChildOrder.forEach((childId, index) => {
            domOrderIndex.set(childId, index);
          });

          const parentMarkdown = taskBlockById.get(parentTaskId)?.markdown || '';
          const markdownOrderIndex = new Map<string, number>();
          if (parentMarkdown) {
            for (const childId of childIds) {
              const pos = parentMarkdown.indexOf(childId);
              if (pos >= 0) {
                markdownOrderIndex.set(childId, pos);
              }
            }
          }

          childIds.sort((leftId, rightId) => {
            const leftDomPos = domOrderIndex.get(leftId);
            const rightDomPos = domOrderIndex.get(rightId);
            const leftHasDomPos = leftDomPos !== undefined;
            const rightHasDomPos = rightDomPos !== undefined;

            if (leftHasDomPos && rightHasDomPos && leftDomPos !== rightDomPos) {
              return leftDomPos - rightDomPos;
            }
            if (leftHasDomPos && !rightHasDomPos) {
              return -1;
            }
            if (!leftHasDomPos && rightHasDomPos) {
              return 1;
            }

            const leftMarkdownPos = markdownOrderIndex.get(leftId);
            const rightMarkdownPos = markdownOrderIndex.get(rightId);
            const leftHasMarkdownPos = leftMarkdownPos !== undefined;
            const rightHasMarkdownPos = rightMarkdownPos !== undefined;

            if (leftHasMarkdownPos && rightHasMarkdownPos && leftMarkdownPos !== rightMarkdownPos) {
              return leftMarkdownPos - rightMarkdownPos;
            }
            if (leftHasMarkdownPos && !rightHasMarkdownPos) {
              return -1;
            }
            if (!leftHasMarkdownPos && rightHasMarkdownPos) {
              return 1;
            }

            return compareBlockOrder(leftId, rightId);
          });
        }
      }

      const buildSqlSubtasksForParent = (parentTaskId: string, path = new Set<string>()): SubTask[] => {
        if (path.has(parentTaskId)) {
          return [];
        }
        if (sqlSubtasksMemo.has(parentTaskId)) {
          return sqlSubtasksMemo.get(parentTaskId)!;
        }

        path.add(parentTaskId);
        const childIds = subtaskChildIdsByParentTask.get(parentTaskId) || [];
        const subtasks: SubTask[] = [];

        for (const childId of childIds) {
          const childBlock = taskBlockById.get(childId);
          if (!childBlock) continue;

          const childAttrs = blockAttrsMap.get(childId) || {};
          const markdown = typeof childBlock.markdown === 'string' ? childBlock.markdown : '';
          const markdownMatch = markdown.match(/\[(x|X| |\/|-)\]/);
          const completed = !!markdownMatch && (markdownMatch[1] === 'x' || markdownMatch[1] === 'X');
          const title = buildFastTitleFromBlock(childBlock) || 'Untitled';
          const status = this.parseTaskStatus(childAttrs, markdown, completed);
          const dateRange = this.resolveTaskDateRange(childAttrs, title, {
            allowInferFromTitle: false,
            createdAtRaw: childBlock.created
          });
          const taskFields = this.buildTaskFieldsFromAttrs(childAttrs, dateRange);
          const archived = this.parseTaskArchivedFlag(childAttrs['custom-task-archived']);
          const childTaskId = childAttrs['custom-task-id'] || `block_${childId}`;
          const nestedSubtasks = buildSqlSubtasksForParent(childId, path);

          subtasks.push({
            id: childTaskId,
            type: 'block',
            title,
            status,
            completed,
            ...taskFields,
            blockId: childId,
            nodeId: childId,
            rootId: childBlock.root_id,
            hPath: childBlock.hpath,
            notebookId: childBlock.box,
            icon: detailLevel === 'full'
              ? rootIcons.get(childBlock.root_id) || getDefaultDocumentIconValue()
              : getDefaultDocumentIconValue(),
            archived,
            completedAt: this.resolveTaskCompletedAt(childAttrs, status, childBlock.updated),
            createdAt: this.parseBlockDateTime(childBlock.created),
            updatedAt: this.parseBlockDateTime(childBlock.updated),
            subtasks: nestedSubtasks.length > 0 ? nestedSubtasks : undefined
          });
        }

        path.delete(parentTaskId);
        sqlSubtasksMemo.set(parentTaskId, subtasks);
        return subtasks;
      };

      const markSubtaskNodesProcessed = (subtasks: SubTask[] | undefined): void => {
        if (!subtasks || subtasks.length === 0) return;
        for (const subtask of subtasks) {
          if (subtask.nodeId) {
            processedIds.add(subtask.nodeId);
          }
          if (subtask.subtasks) {
            markSubtaskNodesProcessed(subtask.subtasks);
          }
        }
      };
      
      const processBlock = async (
        parentBlock: SiyuanBlock, 
        domMap: Map<string, BlockDOMResponse>
      ): Promise<Task | null> => {
        if (processedIds.has(parentBlock.id)) return null;
        
        processedIds.add(parentBlock.id);
        
        const attrs = blockAttrsMap.get(parentBlock.id) || {};
        const taskId = attrs['custom-task-id'] || `block_${parentBlock.id}`;
        
        try {
          if (!useLiveDom) {
            const status = this.parseTaskStatus(attrs, parentBlock.markdown || '', null);

            const sqlSubtasks = shouldBuildNestedSubtasks
              ? buildSqlSubtasksForParent(parentBlock.id)
              : [];
            const subtasks = sqlSubtasks.length > 0 ? sqlSubtasks : undefined;
            markSubtaskNodesProcessed(subtasks);
            const docIcon = detailLevel === 'full' && parentBlock.root_id
              ? rootIcons.get(parentBlock.root_id)
              : undefined;
            const titleFromBlockText = buildFastTitleFromBlock(parentBlock);
            const title = titleFromBlockText || ((parentBlock.markdown || '').includes('((')
              ? (() => {
                  const domEntry = domMap.get(parentBlock.id);
                  const domTitle = domEntry?.dom
                    ? extractTitleFromBlockDom(domEntry.dom, parentBlock.id)
                    : null;
                  return domTitle || '';
                })()
              : '');
            const dateRange = this.resolveTaskDateRange(attrs, title, {
              allowInferFromTitle: true,
              createdAtRaw: parentBlock.created
            });
            const taskFields = this.buildTaskFieldsFromAttrs(attrs, dateRange);
            this.queuePersistInferredTaskDate(parentBlock.id, dateRange);
            const archived = this.parseTaskArchivedFlag(attrs['custom-task-archived']);
            const archivedAtRaw = (attrs['custom-task-archived-at'] || '')
              .split(',')
              .map(item => item.trim())
              .filter(item => item.length > 0)
              .pop() || '';
            const archiveReason = this.normalizeTaskArchiveReason(attrs['custom-task-archive-reason']);
            return {
              id: taskId,
              type: 'block',
              blockId: parentBlock.id,
              blockSort: this.normalizeTaskBlockSort(parentBlock.sort),
              documentOrder: detailLevel === 'full'
                ? documentOrderByBlockId.get(parentBlock.id)
                : undefined,
              rootId: parentBlock.root_id,
              title,
              status,
              ...taskFields,
              hPath: parentBlock.hpath,
              notebookId: parentBlock.box,
              icon: docIcon || getDefaultDocumentIconValue(),
              subtasks,
              archived,
              completedAt: this.resolveTaskCompletedAt(attrs, status, parentBlock.updated),
              archivedAt: archived && archivedAtRaw ? archivedAtRaw : undefined,
              archiveReason: archived ? archiveReason : undefined,
              createdAt: this.parseBlockDateTime(parentBlock.created),
              updatedAt: this.parseBlockDateTime(parentBlock.updated)
            };
          }

          const dom = domMap.get(parentBlock.id);
          if (!dom) {
            log_debug('DOM data not available', { blockId: parentBlock.id });
            return null;
          }
          
          let currentTitle = '';
          let isCurrentCompleted: boolean | undefined;
          let currentMarker: string | null = null;
          {
            const currentDomElement = protyleElement?.querySelector(`[data-node-id="${parentBlock.id}"][data-type="NodeListItem"]`) 
              || protyleElement?.querySelector(`[data-node-id="${parentBlock.id}"]`);
            
            // 如果当前编辑器未命中，则回退到全局查询
            let fallbackElement = currentDomElement;
            if (!fallbackElement) {
              fallbackElement = document.querySelector(`[data-node-id="${parentBlock.id}"][data-type="NodeListItem"]`) 
                || document.querySelector(`[data-node-id="${parentBlock.id}"]`);
            }
            
            // 使用当前编辑器里的元素；若拿不到则回退到全局查询结果
            const elementToUse = currentDomElement || fallbackElement;
            
            currentTitle = this.getTaskTitleHtmlFromElement(elementToUse || null, parentBlock.id);
            
            currentMarker = this.getTaskMarkerFromElement(elementToUse, parentBlock.id);
            if (currentMarker !== null) {
              isCurrentCompleted = taskMarkerToStatus(currentMarker) === 'completed';
            }
          }
          
          const doc = parser.parseFromString(dom.dom, 'text/html');
          
          let parentListItem = doc.querySelector(`[data-node-id="${parentBlock.id}"][data-type="NodeListItem"]`);
          if (!parentListItem) {
            parentListItem = doc.querySelector(`[data-node-id="${parentBlock.id}"]`);
          }
          
          const apiMarker = this.getTaskMarkerFromElement(parentListItem, parentBlock.id);
          const apiMarkerStatus = taskMarkerToStatus(apiMarker);
          
          const cleanHtmlStyle = (html: string) => html.replace(/\{:\s*[^}]*\}/g, '');
          const collectSubtaskNodeIds = (subtasks: SubTask[] | undefined): void => {
            if (!subtasks || subtasks.length === 0) return;
            for (const subtask of subtasks) {
              if (subtask.nodeId) {
                processedIds.add(subtask.nodeId);
              }
              if (subtask.subtasks) {
                collectSubtaskNodeIds(subtask.subtasks);
              }
            }
          };

          const liveSubtasks = this.parseSubtasksFromParsedDoc(doc, parentBlock.id);
          const sqlSubtasks = shouldBuildNestedSubtasks
            ? buildSqlSubtasksForParent(parentBlock.id)
            : [];
          const mergeLiveSubtaskPresentation = (
            fullSubtasks: SubTask[],
            liveItems: SubTask[]
          ): SubTask[] => {
            const liveByNodeId = new Map(
              liveItems
                .filter(item => typeof item.nodeId === 'string' && item.nodeId.length > 0)
                .map(item => [item.nodeId!, item])
            );
            return fullSubtasks.map((subtask) => {
              const liveItem = subtask.nodeId ? liveByNodeId.get(subtask.nodeId) : undefined;
              const isCompleted = liveItem?.completed;
              const liveStatus = liveItem?.status;
              const status = liveStatus === 'in-progress' || liveStatus === 'cancelled'
                ? liveStatus
                : typeof isCompleted === 'boolean'
                  ? (isCompleted ? 'completed' : (subtask.status === 'completed' ? 'pending' : subtask.status))
                  : subtask.status;
              return {
                ...subtask,
                title: liveItem?.title || subtask.title,
                completed: typeof isCompleted === 'boolean' ? isCompleted : subtask.completed,
                status,
                subtasks: subtask.subtasks
                  ? mergeLiveSubtaskPresentation(subtask.subtasks, liveItem?.subtasks || [])
                  : undefined
              };
            });
          };
          const subtasks = sqlSubtasks.length > 0
            ? mergeLiveSubtaskPresentation(sqlSubtasks, liveSubtasks)
            : liveSubtasks;
          collectSubtaskNodeIds(subtasks);
          
          const titleHtml = this.getTaskTitleHtmlFromElement(parentListItem, parentBlock.id);
          const titleFromBlockText = buildFastTitleFromBlock(parentBlock);
          const titleFromApi = cleanHtmlStyle(titleHtml);
          const currentTitleClean = cleanHtmlStyle(currentTitle);
          const title = currentTitleClean || titleFromApi || titleFromBlockText;
          const dateRange = this.resolveTaskDateRange(attrs, title, {
            allowInferFromTitle: true,
            createdAtRaw: parentBlock.created
          });
          const taskFields = this.buildTaskFieldsFromAttrs(attrs, dateRange);
          this.queuePersistInferredTaskDate(parentBlock.id, dateRange);

          let status: TaskStatus;

          let markdownStatus: 'pending' | 'completed' | null = null;
          let markdownNativeStatus: TaskStatus | null = null;
          if (parentBlock.markdown) {
            const markdownMatch = parentBlock.markdown.match(/\[(x|X| |\/|-)\]/);
            const markdownMarkerStatus = taskMarkerToStatus(markdownMatch?.[1]);
            if (markdownMarkerStatus === 'in-progress' || markdownMarkerStatus === 'cancelled') {
              markdownNativeStatus = markdownMarkerStatus;
            } else if (markdownMarkerStatus === 'completed') {
              markdownStatus = 'completed';
            } else if (markdownMarkerStatus !== null) {
              markdownStatus = 'pending';
            }
          }
          
          const attrStatus = attrs['custom-task-status'] as TaskStatus | undefined;
          const hasValidAttrStatus = !!(attrStatus && isKnownTaskStatus(attrStatus));
          const isCompletedBySignals =
            isCurrentCompleted === true ||
            apiMarkerStatus === 'completed' ||
            markdownStatus === 'completed';
          const isUncheckedBySignals =
            isCurrentCompleted === false ||
            (apiMarkerStatus !== null && apiMarkerStatus !== 'completed') ||
            markdownStatus === 'pending';

          if (currentMarker === '/' || currentMarker === '-') {
            status = taskMarkerToStatus(currentMarker) || 'pending';
          } else if (apiMarker === '/' || apiMarker === '-') {
            status = taskMarkerToStatus(apiMarker) || 'pending';
          } else if (markdownNativeStatus) {
            status = markdownNativeStatus;
          } else if (isCompletedBySignals) {
            status = attrStatus === 'cancelled' ? 'cancelled' : (hasValidAttrStatus && isClosedTaskStatus(attrStatus) ? attrStatus : 'completed');
          } else if (isUncheckedBySignals) {
            if (attrStatus === 'cancelled') {
              status = 'cancelled';
            } else if (hasValidAttrStatus && !isClosedTaskStatus(attrStatus)) {
              status = attrStatus!;
            } else {
              status = 'pending';
            }
          } else if (hasValidAttrStatus) {
            status = attrStatus!;
          } else {
            status = 'pending';
          }
          
          processedIds.add(parentBlock.id);
          
          const docIcon = parentBlock.root_id ? rootIcons.get(parentBlock.root_id) : undefined;
          const archived = this.parseTaskArchivedFlag(attrs['custom-task-archived']);
          const archivedAtRaw = (attrs['custom-task-archived-at'] || '')
            .split(',')
            .map(item => item.trim())
            .filter(item => item.length > 0)
            .pop() || '';
          const archiveReason = this.normalizeTaskArchiveReason(attrs['custom-task-archive-reason']);
          
          return {
            id: taskId,
            type: 'block',
            blockId: parentBlock.id,
            blockSort: this.normalizeTaskBlockSort(parentBlock.sort),
            documentOrder: documentOrderByBlockId.get(parentBlock.id),
            rootId: parentBlock.root_id,
            title: title,
            status: status,
            ...taskFields,
            hPath: parentBlock.hpath,
            notebookId: parentBlock.box,
            icon: docIcon || getDefaultDocumentIconValue(),
            subtasks: subtasks.length > 0 ? subtasks : undefined,
            archived,
            completedAt: this.resolveTaskCompletedAt(attrs, status, parentBlock.updated),
            archivedAt: archived && archivedAtRaw ? archivedAtRaw : undefined,
            archiveReason: archived ? archiveReason : undefined,
            createdAt: this.parseBlockDateTime(parentBlock.created),
            updatedAt: this.parseBlockDateTime(parentBlock.updated)
          };
        } catch (error) {
          handleError('Failed to process task block', error, { blockId: parentBlock.id });
          return null;
        }
      };
      
      const chunks = [];
      for (let i = 0; i < parentBlocks.length; i += BATCH_SIZE) {
        chunks.push(parentBlocks.slice(i, i + BATCH_SIZE));
      }

      const extractTitleFromBlockDom = (domHtml: string, blockId: string): string | null => {
        try {
          const doc = parser.parseFromString(domHtml, 'text/html');
          const listItem =
            doc.querySelector(`[data-node-id="${blockId}"][data-type="NodeListItem"]`) ||
            doc.querySelector(`[data-node-id="${blockId}"]`);
          const rawTitle = this.getTaskTitleHtmlFromElement(listItem, blockId);
          return rawTitle.replace(/\{:\s*[^}]*\}/g, '').trim();
        } catch {
          return null;
        }
      };
    
      for (const chunk of chunks) {
        // SQL title parsing already preserves inline memos and block refs.
        // Fetching DOM solely to rehydrate those titles made every full
        // structural refresh issue one DOM batch per ten tasks (often
        // thousands of requests). Live-DOM refreshes still fetch the DOM for
        // marker/title reconciliation; the non-live path hydrates visible
        // titles lazily in the view layer instead.
        const domMap = useLiveDom
          ? await getBlockDOMBatch(chunk.map(block => block.id))
          : new Map<string, BlockDOMResponse>();
        
        const results = await Promise.all(chunk.map(block => processBlock(block, domMap)));
        const validResults = results.filter((result): result is Task => result !== null);
        tasks.push(...validResults);
      }
      } catch (error) {
        handleError('Failed to get task list', error);
        throw error;
      }
      
      return shouldFilterTopLevelCompleted
        ? tasks.filter(task => task.status !== 'completed')
        : tasks;
    }

  public static async saveBlockTasksCache(tasks: Task[]): Promise<void> {
    this.saveLocalBlockTasksCache({
      version: TASK_CONFIG.CACHE_VERSION,
      tasks,
      excludedNotebookIds: this.getExcludedNotebookIdsSorted(),
      updatedAt: new Date().toISOString()
    });
    this.setMemoryCache(tasks, Date.now(), 'full');
  }
  
  static async clearCache(): Promise<void> {
    this.cacheGeneration += 1;
    invalidateBlockDOMCache();
    this.clearLocalBlockTasksCache();
    this.setMemoryCache(null, 0, 'full');
    this.blockTasksFetchPromise = null;
    this.scopedMemoryCache.clear();
    this.scopedBlockTasksFetchPromises.clear();
    this.incrementalTaskFetchPromises.clear();
  }
  
  static async createBlockTask(
    task: Omit<Task, 'id' | 'type' | 'createdAt' | 'updatedAt' | 'blockId' | 'hPath' | 'notebookId'>,
    notebookId: string,
    docPath: string,
    options: { emitTaskAdded?: boolean; inferDatesFromTitle?: boolean } = {}
  ): Promise<{ taskId: string; blockId: string }> {
    const trimmedTitle = task.title?.trim();
    if (!trimmedTitle) {
      throw new Error(translate('api.errors.taskTitleRequired', 'Task title cannot be empty'));
    }

    const attrs: { [key: string]: string } = {
      'custom-task-id': generateTaskId(),
      'custom-task-priority': task.priority
    };

    const normalizedStartDate = typeof task.startDate === 'string' ? task.startDate.trim() : '';
    const normalizedDueDate = typeof task.dueDate === 'string' ? task.dueDate.trim() : '';
    const normalizedStartTime = typeof task.startTime === 'string' ? task.startTime.trim() : '';
    const normalizedDueTime = typeof task.dueTime === 'string' ? task.dueTime.trim() : '';

    let resolvedStartDate = normalizedStartDate;
    let resolvedDueDate = normalizedDueDate;
    let resolvedStartTime = normalizedStartTime;
    let resolvedDueTime = normalizedDueTime;

    if (!resolvedStartDate && !resolvedDueDate && options.inferDatesFromTitle !== false && this.isAutoRecognizeTaskDateEnabled()) {
      const inferredDateRange = this.extractDateRangeFromTaskTitle(trimmedTitle);
      if (inferredDateRange?.startDate || inferredDateRange?.dueDate) {
        resolvedStartDate = inferredDateRange.startDate || '';
        resolvedDueDate = inferredDateRange.dueDate || '';
        resolvedStartTime = inferredDateRange.startTime || '';
        resolvedDueTime = inferredDateRange.dueTime || '';
      }
    }

    if (resolvedStartDate) {
      attrs['custom-task-start-date'] = resolvedStartDate;
    }

    if (resolvedDueDate) {
      attrs['custom-task-due-date'] = resolvedDueDate;
    }

    if (resolvedStartTime) {
      attrs['custom-task-start-time'] = resolvedStartTime;
    }

    if (resolvedDueTime) {
      attrs['custom-task-due-time'] = resolvedDueTime;
    }

    if (task.pinned) {
      attrs['custom-task-pinned'] = '1';
    }

    const tagAttrs = buildTaskTagAttrs(task.tags, task.groupId);
    if (tagAttrs.attrs['custom-task-group']) {
      attrs['custom-task-group'] = tagAttrs.attrs['custom-task-group'];
    }
    if (tagAttrs.attrs['custom-task-tags']) {
      attrs['custom-task-tags'] = tagAttrs.attrs['custom-task-tags'];
    }

    if (task.description && task.description.trim()) {
      attrs['custom-task-description'] = task.description.trim();
    }

    const reminderType = normalizeTaskReminderType(task.reminderType);
    const reminderCustomTime = normalizeTaskReminderCustomTime(task.reminderCustomTime);
    if (reminderType) {
      attrs['custom-task-reminder-type'] = reminderType;
    }
    if (reminderType === 'custom' && reminderCustomTime) {
      attrs['custom-task-reminder-custom-time'] = reminderCustomTime;
    }

    if (task.status && task.status !== 'pending') {
      attrs['custom-task-status'] = task.status;
    }
    if (isCompletedTaskStatus(task.status)) {
      attrs[TASK_COMPLETED_AT_ATTR] = typeof task.completedAt === 'string' && task.completedAt.trim().length > 0
        ? task.completedAt.trim()
        : new Date().toISOString();
    }

    const taskMarker = taskStatusToTaskMarker(task.status);
    const taskMarkdown = `- [${taskMarker}] ${trimmedTitle}`;

    try {
      log_debug('Creating block task', { notebookId, docPath, taskMarkdown });

      const ids = await getIDsByHPath(notebookId, docPath);
      log_debug('Resolved document IDs', ids);
      
      if (!ids || ids.length === 0) {
        throw new Error(translate('api.errors.documentNotFound', 'Document not found'));
      }

      const rootId = ids[0];
      log_debug('Resolved document root ID', rootId);

      const containerListId = await this.resolveTaskContainerListId(rootId);
      const insertParentId = containerListId || rootId;
      const result = await appendBlock('markdown', taskMarkdown, insertParentId);
      log_debug('appendBlock result', JSON.stringify(result, null, 2));

      if (result && result.length > 0) {
        let listItemBlockId = '';

        log_debug('doOperations count', result[0].doOperations.length);
        
        for (let i = 0; i < result[0].doOperations.length; i++) {
          const op = result[0].doOperations[i] as any;
          log_debug(`Inspecting doOperation[${i}]`, { id: op.id, objectType: op.objectType, type: op.type });
          
          if (op.objectType === 'NodeListItem') {
            listItemBlockId = op.id;
            log_debug('Detected NodeListItem', listItemBlockId);
            break;
          }
          
          if (op.data && typeof op.data === 'string') {
            const parser = new DOMParser();
            const doc = parser.parseFromString(op.data, 'text/html');
            const listItem = doc.querySelector('[data-type="NodeListItem"]');
            if (listItem) {
              const nodeId = listItem.getAttribute('data-node-id');
              if (nodeId) {
                listItemBlockId = nodeId;
                log_debug('Parsed NodeListItem from operation HTML', listItemBlockId);
                break;
              }
            }
          }
        }

        if (!listItemBlockId && insertParentId !== rootId) {
          log_debug('Falling back to query task block from list container', insertParentId);
          const childBlocks = await sql(`
            SELECT id, type, subtype
            FROM blocks
            WHERE parent_id = '${this.escapeSqlLiteral(insertParentId)}'
            AND type IN ('i', 'p')
            AND subtype = 't'
            ORDER BY created DESC
            LIMIT 1
          `);
          log_debug('SQL fallback result 1', childBlocks);
          if (childBlocks && childBlocks.length > 0) {
            listItemBlockId = childBlocks[0].id;
            log_debug('Resolved task block from list container', listItemBlockId);
          }
        }

        if (!listItemBlockId) {
          const parentBlockId = result[0].doOperations[result[0].doOperations.length - 1]?.id || result[0].doOperations[0].id;
          log_debug('Falling back to query child task block from parent block', parentBlockId);
          
          const childBlocks = await sql(`
            SELECT id, type, subtype
            FROM blocks
            WHERE parent_id = '${this.escapeSqlLiteral(parentBlockId)}' 
            AND type = 'l' 
            AND subtype = 't'
            ORDER BY created DESC
            LIMIT 1
          `);
          log_debug('SQL fallback result 2', childBlocks);

          if (childBlocks && childBlocks.length > 0) {
            listItemBlockId = childBlocks[0].id;
            log_debug('Resolved task block from parent block', listItemBlockId);
          }
        }

        if (!listItemBlockId) {
          log_debug('Falling back to query the most recent task block from root');
          
          const childBlocks = await sql(`
            SELECT id, type, subtype
            FROM blocks
            WHERE root_id = '${this.escapeSqlLiteral(rootId)}' 
            AND type = 'l' 
            AND subtype = 't'
            ORDER BY created DESC
            LIMIT 3
          `);
          log_debug('SQL fallback result 3', childBlocks);

          if (childBlocks && childBlocks.length > 0) {
            const now = Date.now();
            for (const block of childBlocks) {
              const blockTime = new Date(block.created || block.updated).getTime();
              if (now - blockTime < TASK_CONFIG.RECENT_TASK_WINDOW) {
                listItemBlockId = block.id;
                log_debug('Matched a recently created task block', listItemBlockId);
                break;
              }
            }
            
            if (!listItemBlockId && childBlocks.length > 0) {
              listItemBlockId = childBlocks[0].id;
              log_debug('Using the latest task block as fallback', listItemBlockId);
            }
          }
        }

        log_debug('Final task block ID', listItemBlockId);
        log_debug('Preparing to write attrs', attrs);

        if (listItemBlockId && Object.keys(attrs).length > 0) {
          await setBlockAttrs(listItemBlockId, attrs);
          log_debug('Task attrs written successfully');
          
          const verifyAttrs = await getBlockAttrs(listItemBlockId);
          log_debug('Attr verification after write', verifyAttrs);
        }

        let resolvedListId = containerListId || '';
        if (!resolvedListId && listItemBlockId) {
          try {
            const listRows = await sql(`
              SELECT parent_id, type, subtype
              FROM blocks
              WHERE id = '${this.escapeSqlLiteral(listItemBlockId)}'
              LIMIT 1
            `);
            const parentId = listRows?.[0]?.parent_id as string | undefined;
            if (parentId) {
              const parentRows = await sql(`
                SELECT id, type, subtype
                FROM blocks
                WHERE id = '${this.escapeSqlLiteral(parentId)}'
                LIMIT 1
              `);
              const parentBlock = parentRows?.[0];
              if (parentBlock && parentBlock.type === 'l' && parentBlock.subtype === 't') {
                resolvedListId = parentId;
              }
            }
          } catch {
          }
        }

        if (resolvedListId) {
          await this.markTaskContainerList(resolvedListId, rootId);
        }

        refreshOpenDocumentIfVisible(rootId);

        const createResult = {
          taskId: attrs['custom-task-id'],
          blockId: listItemBlockId || result[0].doOperations[0].id
        };

        await this.clearCache();
        if (options.emitTaskAdded !== false) {
          eventBus.emit(Events.TASK_ADDED, createResult);
        }

        return createResult;
      }

      throw new Error('Failed to create block');
    } catch (error) {
      handleError('Failed to create block task', error, { notebookId, docPath, taskTitle: task.title });
      throw error;
    }
  }
  
  static async updateTask(taskId: string, updates: Partial<Task>): Promise<void> {
    const blockId = await this.resolveBlockIdByTaskId(taskId);
    if (!blockId) {
      return;
    }

    const attrsToUpdate: { [key: string]: string } = {};
    if (updates.status !== undefined) {
      const statusAttrs = buildTaskStatusAttrs(
        updates.status,
        updates.completedAt,
        updates.statusAutomatic === true
      );
      attrsToUpdate['custom-task-status'] = statusAttrs['custom-task-status'];
      attrsToUpdate[TASK_STATUS_AUTOMATIC_ATTR] = statusAttrs[TASK_STATUS_AUTOMATIC_ATTR];
      attrsToUpdate[TASK_COMPLETED_AT_ATTR] = statusAttrs[TASK_COMPLETED_AT_ATTR];
    }
    if (updates.priority !== undefined) {
      attrsToUpdate['custom-task-priority'] = updates.priority || '';
    }
    if (updates.startDate !== undefined) {
      attrsToUpdate['custom-task-start-date'] = updates.startDate || '';
    }
    if (updates.startTime !== undefined) {
      attrsToUpdate['custom-task-start-time'] = updates.startTime || '';
    }
    if (updates.dueDate !== undefined) {
      attrsToUpdate['custom-task-due-date'] = updates.dueDate || '';
    }
    if (updates.dueTime !== undefined) {
      attrsToUpdate['custom-task-due-time'] = updates.dueTime || '';
    }
    if (updates.tags !== undefined || updates.groupId !== undefined) {
      const tagAttrs = buildTaskTagAttrs(updates.tags, updates.groupId);
      attrsToUpdate['custom-task-tags'] = tagAttrs.attrs['custom-task-tags'];
      attrsToUpdate['custom-task-group'] = tagAttrs.attrs['custom-task-group'];
    }
    if (updates.pinned !== undefined) {
      attrsToUpdate['custom-task-pinned'] = updates.pinned ? '1' : '';
    }
    if (updates.description !== undefined) {
      attrsToUpdate['custom-task-description'] = updates.description || '';
    }
    if (updates.reminderType !== undefined) {
      const reminderType = normalizeTaskReminderType(updates.reminderType);
      attrsToUpdate['custom-task-reminder-type'] = reminderType || '';
      if (reminderType !== 'custom') {
        attrsToUpdate['custom-task-reminder-custom-time'] = '';
      }
    }
    if (updates.reminderCustomTime !== undefined) {
      attrsToUpdate['custom-task-reminder-custom-time'] = normalizeTaskReminderCustomTime(updates.reminderCustomTime) || '';
    }
    if (updates.backgroundColor !== undefined) {
      attrsToUpdate['custom-task-background-color'] = updates.backgroundColor || '';
    }
    if (updates.urgent !== undefined) {
      attrsToUpdate['custom-task-urgent'] = updates.urgent ? 'true' : '';
    }
    if (updates.archived !== undefined) {
      attrsToUpdate['custom-task-archived'] = updates.archived ? '1' : '';
    }
    if (updates.archivedAt !== undefined) {
      attrsToUpdate['custom-task-archived-at'] = updates.archivedAt || '';
    }
    if (updates.completedAt !== undefined && updates.status === undefined) {
      attrsToUpdate[TASK_COMPLETED_AT_ATTR] = updates.completedAt || '';
    }
    if (updates.archiveReason !== undefined) {
      attrsToUpdate['custom-task-archive-reason'] = updates.archiveReason || '';
    }

    if (Object.keys(attrsToUpdate).length === 0) {
      return;
    }

    await setBlockAttrs(blockId, attrsToUpdate);
    if (updates.status !== undefined) {
      await syncTaskListItemMarkerByStatus(blockId, updates.status);
    }
    await this.clearCache();
  }

  static async archiveTask(taskId: string, reason: 'manual' | 'auto' = 'manual'): Promise<void> {
    const blockId = await this.resolveBlockIdByTaskId(taskId);
    if (!blockId) {
      return;
    }

    const normalizedReason = reason === 'auto' ? 'auto' : 'manual';
    await setBlockAttrs(blockId, {
      'custom-task-archived': '1',
      'custom-task-archived-at': new Date().toISOString(),
      'custom-task-archive-reason': normalizedReason
    });
    await this.clearCache();
  }

  static async unarchiveTask(taskId: string): Promise<void> {
    const blockId = await this.resolveBlockIdByTaskId(taskId);
    if (!blockId) {
      return;
    }

    await setBlockAttrs(blockId, {
      'custom-task-archived': '',
      'custom-task-archived-at': '',
      'custom-task-archive-reason': ''
    });
    await this.clearCache();
  }

  static async setTaskRepeatRule(task: Task, frequency: RepeatFrequency | RepeatRuleInput): Promise<RepeatSeries | null> {
    if (task.type !== 'block') {
      return null;
    }
    return setTaskRepeatSeries(task, frequency);
  }

  static async getTaskRepeatRule(task: Task): Promise<RepeatFrequency> {
    if (task.type !== 'block') {
      return 'none';
    }
    return getTaskRepeatFrequency(task);
  }

  static async updateRepeatInstanceStatus(task: Task, status: TaskStatus): Promise<string> {
    if (!task.repeatSeriesId || !task.repeatInstanceDate) {
      return '';
    }
    const completedAt = await setRepeatInstanceStatus(task.repeatSeriesId, task.repeatInstanceDate, status);
    if (isCompletedTaskStatus(status)) {
      void awardTaskCompletion({
        ...task,
        status,
        completedAt: completedAt || task.completedAt || new Date().toISOString()
      }).catch((error) => {
        console.error('[Rewards] Failed to award repeat task completion:', error);
      });
    }
    return completedAt;
  }

  static async moveTask(taskId: string, targetRootId: string, preferredBlockId?: string): Promise<{ blockId: string; parentId: string }> {
    const normalizedTaskId = typeof taskId === 'string' ? taskId.trim() : '';
    const normalizedRootId = typeof targetRootId === 'string' ? targetRootId.trim() : '';
    if (!normalizedTaskId || !normalizedRootId) {
      throw new Error(translate('api.errors.moveTaskTargetRequired', 'Missing target information required to move the task'));
    }

    const normalizedPreferredBlockId = typeof preferredBlockId === 'string' ? preferredBlockId.trim() : '';
    const resolvedBlockId = normalizedPreferredBlockId || await this.resolveBlockIdByTaskId(normalizedTaskId);
    if (!resolvedBlockId) {
      throw new Error(translate('api.errors.moveTaskNotFound', 'Could not find the task block to move'));
    }
    const blockId = await this.resolveStructuralTaskBlockId(resolvedBlockId);
    if (!blockId) {
      throw new Error(translate('api.errors.moveTaskNotFound', 'Could not find the task block to move'));
    }

    // The picker supplies a document root ID. Validate its type, then use a
    // DOM-verified non-empty list when one exists. Reparenting remains an
    // atomic delete+insert transaction and never calls moveBlock.
    const targetRows = await sql(`
      SELECT id, type
      FROM blocks
      WHERE id = '${this.escapeSqlLiteral(normalizedRootId)}'
        AND type = 'd'
      LIMIT 1
    `) as Array<{ id?: string; type?: string }>;
    if (!targetRows?.[0]?.id) {
      throw new Error(translate('api.errors.documentNotFound', 'Document not found'));
    }

    markTaskStructureChangePending([blockId, normalizedRootId]);
    const existingContainer = await this.resolveSafeTaskContainerList(normalizedRootId);
    const listId = existingContainer?.listId || await this.moveTaskItemIntoFreshList(blockId, normalizedRootId);
    if (existingContainer) {
      await this.moveTaskItemIntoExistingList(blockId, existingContainer.listId, existingContainer.previousId);
    }
    await this.clearCache();
    publishTaskStructureChange([blockId, normalizedRootId]);

    return { blockId, parentId: listId };
  }

  /** Move a task block under another task, making it a nested task. */
  static async moveTaskIntoTask(taskId: string, targetTaskId: string): Promise<{ blockId: string; parentId: string }> {
    const normalizedTaskId = typeof taskId === 'string' ? taskId.trim() : '';
    const normalizedTargetId = typeof targetTaskId === 'string' ? targetTaskId.trim() : '';
    if (!normalizedTaskId || !normalizedTargetId || normalizedTaskId === normalizedTargetId) {
      throw new Error(translate('api.errors.moveTaskTargetRequired', 'Missing target information required to move the task'));
    }

    let blockId = await this.resolveBlockIdByTaskId(normalizedTaskId);
    let targetBlockId = await this.resolveBlockIdByTaskId(normalizedTargetId);
    if (!blockId || !targetBlockId) {
      throw new Error(translate('api.errors.moveTaskNotFound', 'Could not find the task block to move'));
    }

    // Task metadata may be attached to the paragraph child (`type='p'`).
    // Structural moves must operate on the owning list-item (`type='i'`).
    const resolveListItem = async (id: string): Promise<string> => {
      const rows = await sql(`
        SELECT id, parent_id, type, subtype FROM blocks
        WHERE id = '${this.escapeSqlLiteral(id)}' LIMIT 1
      `) as Array<{ id?: string; parent_id?: string; type?: string; subtype?: string }>;
      const row = rows?.[0];
      if (!row) return id;
      if (String(row.type || '').toLowerCase() === 'i') return id;
      const parentId = typeof row.parent_id === 'string' ? row.parent_id : '';
      if (!parentId) return id;
      const parentRows = await sql(`
        SELECT id, type, subtype FROM blocks
        WHERE id = '${this.escapeSqlLiteral(parentId)}' LIMIT 1
      `) as Array<{ id?: string; type?: string; subtype?: string }>;
      return String(parentRows?.[0]?.type || '').toLowerCase() === 'i' ? parentId : id;
    };
    blockId = await resolveListItem(blockId);
    targetBlockId = await resolveListItem(targetBlockId);
    // Prevent cycles by ensuring the target is not inside the source subtree.
    const escapedSource = this.escapeSqlLiteral(blockId);
    const escapedTarget = this.escapeSqlLiteral(targetBlockId);
    const descendants = await sql(`
      WITH RECURSIVE descendants(id) AS (
        SELECT id FROM blocks WHERE id = '${escapedSource}'
        UNION ALL
        SELECT b.id FROM blocks b JOIN descendants d ON b.parent_id = d.id
      )
      SELECT id FROM descendants WHERE id = '${escapedTarget}' LIMIT 1
    `).catch(() => [] as Array<{ id?: string }>);
    if (Array.isArray(descendants) && descendants.length > 0) {
      throw new Error(translate('api.errors.moveTaskCycle', 'Cannot move a task into itself or one of its descendants'));
    }

    // Prefer the target's existing nested task list so sibling ordering is
    // preserved. When absent, use the same atomic DOM replacement strategy as
    // Task Horizon: replace the source item with a newly-created nested list
    // containing the source item's DOM.
    let parentId = targetBlockId;
    try {
      const childLists = await sql(`
        SELECT id FROM blocks
        WHERE parent_id = '${escapedTarget}'
          AND type = 'l' AND subtype = 't'
        ORDER BY sort ASC, created ASC
        LIMIT 1
      `) as Array<{ id?: string }>;
      const childListId = childLists?.[0]?.id;
      if (typeof childListId === 'string' && childListId.trim()) {
        parentId = childListId.trim();
      }
    } catch {
      // Fall through to nested-list creation below.
    }
    if (parentId === targetBlockId) {
      let previousChildId = '';
      try {
        const targetChildren = await getChildBlocks(targetBlockId);
        const ids = (Array.isArray(targetChildren) ? targetChildren : [])
          .map((child: any) => typeof child?.id === 'string' ? child.id.trim() : '')
          .filter(Boolean);
        previousChildId = ids[ids.length - 1] || '';
      } catch {
        const targetRows = await sql(`
          SELECT id FROM blocks
          WHERE parent_id = '${escapedTarget}'
          ORDER BY sort ASC, created ASC, id ASC
        `) as Array<{ id?: string }>;
        previousChildId = typeof targetRows?.[targetRows.length - 1]?.id === 'string'
          ? targetRows[targetRows.length - 1].id!.trim()
          : '';
      }
      markTaskStructureChangePending([blockId, targetBlockId]);
      const listId = await this.moveTaskItemIntoFreshList(blockId, targetBlockId, previousChildId);
      await this.clearCache();
      publishTaskStructureChange([blockId, targetBlockId]);
      return { blockId, parentId: listId };
    }
    markTaskStructureChangePending([blockId, targetBlockId]);
    await moveBlock(blockId, undefined, parentId);
    try { await request('/api/sqlite/flushTransaction', {}); } catch { /* older kernels */ }
    await this.clearCache();
    publishTaskStructureChange([blockId, targetBlockId]);
    return { blockId, parentId };
  }

  /** Detach a subtask so it becomes a sibling of its former parent task. */
  static async moveTaskOutOfParent(taskId: string, parentTaskId: string, targetTaskId?: string, position?: 'before' | 'after'): Promise<{ blockId: string; parentId: string }> {
    let blockId = await this.resolveBlockIdByTaskId(taskId);
    let parentBlockId = await this.resolveBlockIdByTaskId(parentTaskId);
    if (!blockId || !parentBlockId || blockId === parentBlockId) {
      throw new Error(translate('api.errors.moveTaskNotFound', 'Could not find the task block to move'));
    }

    // Task metadata can be attached to the paragraph child of a list item.
    // Structural moves must operate on the owning list-item block, otherwise
    // moving a nested task may detach only its paragraph and make the task
    // appear to disappear from the hierarchy.
    const resolveListItem = async (id: string): Promise<string> => {
      const rows = await sql(`
        SELECT id, parent_id, type FROM blocks
        WHERE id = '${this.escapeSqlLiteral(id)}' LIMIT 1
      `) as Array<{ id?: string; parent_id?: string; type?: string }>;
      const row = rows?.[0];
      if (!row || String(row.type || '').toLowerCase() === 'i') return id;
      const ownerId = typeof row.parent_id === 'string' ? row.parent_id.trim() : '';
      if (!ownerId) return id;
      const ownerRows = await sql(`
        SELECT type FROM blocks
        WHERE id = '${this.escapeSqlLiteral(ownerId)}' LIMIT 1
      `) as Array<{ type?: string }>;
      return String(ownerRows?.[0]?.type || '').toLowerCase() === 'i' ? ownerId : id;
    };
    blockId = await resolveListItem(blockId);
    parentBlockId = await resolveListItem(parentBlockId);
    // A task can be nested several levels deep.  Walking its ancestors lets us
    // identify the outermost task list, which is the destination when a drag
    // is released outside all task cards.  Using only the immediate parent's
    // list would promote a grandchild by one level and leave it as a subtask.
    const resolveOutermostTaskList = async (id: string): Promise<string> => {
      let currentId = id;
      let outermostListId = '';
      const visited = new Set<string>();
      for (let depth = 0; depth < TASK_CONFIG.MAX_SUBTASK_DEPTH + 8 && currentId && !visited.has(currentId); depth++) {
        visited.add(currentId);
        const rows = await sql(`
          SELECT id, parent_id, type, subtype
          FROM blocks
          WHERE id = '${this.escapeSqlLiteral(currentId)}' LIMIT 1
        `) as Array<{ id?: string; parent_id?: string; type?: string; subtype?: string }>;
        const row = rows?.[0];
        if (!row) break;
        const rowId = typeof row.id === 'string' ? row.id.trim() : currentId;
        if (String(row.type || '').toLowerCase() === 'l' && String(row.subtype || '').toLowerCase() === 't') {
          outermostListId = rowId;
        }
        currentId = typeof row.parent_id === 'string' ? row.parent_id.trim() : '';
      }
      return outermostListId;
    };

    let targetBlockId = targetTaskId ? await this.resolveBlockIdByTaskId(targetTaskId) : '';
    if (targetBlockId) {
      targetBlockId = await resolveListItem(targetBlockId);
      // Guard against stale/hidden task-manager instances attempting to move
      // a task relative to one of its own descendants. The UI normally blocks
      // this case, but the repository must enforce it as well.
      const descendants = await sql(`
        WITH RECURSIVE descendants(id) AS (
          SELECT id FROM blocks WHERE id = '${this.escapeSqlLiteral(blockId)}'
          UNION ALL
          SELECT b.id FROM blocks b JOIN descendants d ON b.parent_id = d.id
        )
        SELECT id FROM descendants WHERE id = '${this.escapeSqlLiteral(targetBlockId)}' LIMIT 1
      `).catch(() => [] as Array<{ id?: string }>);
      if (Array.isArray(descendants) && descendants.length > 0) {
        throw new Error(translate('api.errors.moveTaskCycle', 'Cannot move a task into itself or one of its descendants'));
      }
    }

    // With an explicit target, use the target's containing task list. This
    // supports dropping a nested task before/after a top-level card as well as
    // reordering within a nested list. Without a target, append to the
    // outermost list so the task becomes a standalone card.
    let destinationListId = '';
    if (targetBlockId) {
      const targetRows = await sql(`
        SELECT parent_id FROM blocks
        WHERE id = '${this.escapeSqlLiteral(targetBlockId)}' LIMIT 1
      `) as Array<{ parent_id?: string }>;
      const candidate = typeof targetRows?.[0]?.parent_id === 'string' ? targetRows[0].parent_id.trim() : '';
      if (candidate) {
        const listRows = await sql(`
          SELECT type, subtype FROM blocks
          WHERE id = '${this.escapeSqlLiteral(candidate)}' LIMIT 1
        `) as Array<{ type?: string; subtype?: string }>;
        if (String(listRows?.[0]?.type || '').toLowerCase() === 'l'
          && String(listRows?.[0]?.subtype || '').toLowerCase() === 't') {
          destinationListId = candidate;
        }
      }
    }
    if (!destinationListId) {
      destinationListId = await resolveOutermostTaskList(blockId);
    }
    if (!destinationListId) {
      throw new Error(translate('api.errors.moveTaskTargetRequired', 'Missing target information required to move the task'));
    }

    let previousId = '';
    const siblings = await sql(`
      SELECT id FROM blocks
      WHERE parent_id = '${this.escapeSqlLiteral(destinationListId)}'
      ORDER BY sort ASC, created ASC, id ASC
    `) as Array<{ id?: string }>;
    const ids = siblings.map(row => row.id || '').filter(Boolean).filter(id => id !== blockId);
    if (targetBlockId && position === 'before') {
      const index = ids.indexOf(targetBlockId);
      previousId = index > 0 ? ids[index - 1] : '';
    } else if (targetBlockId && position === 'after') {
      previousId = targetBlockId;
    } else {
      // No target means a drop on the list background: append to the end.
      previousId = ids[ids.length - 1] || '';
    }

    markTaskStructureChangePending([blockId, parentBlockId, targetBlockId]);
    await moveBlock(blockId, previousId || undefined, destinationListId);
    try { await request('/api/sqlite/flushTransaction', {}); } catch { /* older kernels */ }
    await this.clearCache();
    publishTaskStructureChange([blockId, parentBlockId, targetBlockId]);
    return { blockId, parentId: destinationListId };
  }
  
  static async deleteTask(taskId: string): Promise<void> {
    const blockId = await this.resolveBlockIdByTaskId(taskId);
    if (!blockId) {
      return;
    }

    await deleteBlock(blockId);
    await this.clearCache();
  }
  
  static async updateSubtaskInCache(parentTaskId: string, subtaskId: string, completed: boolean): Promise<void> {
    let cachedTasks = this.memoryCache.detailLevel === 'full'
      ? this.memoryCache.tasks
      : null;

    if (!cachedTasks) {
      const cachedData = this.loadLocalBlockTasksCache();
      const parsed = typeof cachedData === 'string' ? JSON.parse(cachedData) : cachedData;
      if (parsed && Array.isArray(parsed.tasks)) {
        cachedTasks = parsed.tasks as Task[];
      }
    }

    if (!cachedTasks || cachedTasks.length === 0) {
      return;
    }

    const parentTask = cachedTasks.find(
      t => t.id === parentTaskId || (t.blockId && t.blockId === parentTaskId)
    );
    if (!parentTask) {
      return;
    }

    const changed = this.setSubtaskCompletion(parentTask.subtasks, subtaskId, completed);
    if (changed) {
      parentTask.updatedAt = new Date().toISOString();
      await this.saveBlockTasksCache(cachedTasks);
    }
  }
  
  static async getTaskByBlockId(blockId: string, useCache: boolean = false): Promise<Task | null> {
    try {
      const taskMap = await this.getTasksByBlockIds([blockId], useCache, undefined, { useLiveDom: false });
      return taskMap.get(blockId) || null;
    } catch (error) {
      handleError('Failed to get task by blockId', error, { blockId });
      return null;
    }
  }

  private static async fetchIncrementalTasksByBlockIds(
    scopedIds: string[],
    scope: TaskQueryScope | null,
    useLiveDom: boolean,
    detailLevel: TaskFetchDetailLevel,
    cacheGeneration: number
  ): Promise<Map<string, Task>> {
    if (!useLiveDom && detailLevel === 'light') {
      try {
        const { tasks: kernelTasks } = await this.getKernelLightTasksByBlockIds(
          scopedIds,
          scope,
          { attachRepeatMetadata: true }
        );
        if (kernelTasks.length > 0) {
          const kernelTaskMap = new Map<string, Task>();
          for (const task of kernelTasks) {
            if (task.blockId) {
              kernelTaskMap.set(task.blockId, task);
            }
          }
          return kernelTaskMap;
        }
      } catch (error) {
        if (!isKernelRpcUnavailable(error)) {
          console.debug('[TaskRepository] kernel block-id light fetch skipped', error);
        }
      }
    }

    const taskMap = await this.fetchBlockTasksByIds(scopedIds, scope, useLiveDom);
    const enrichedTasks = await attachRepeatMetadataToTasks(Array.from(taskMap.values()));
    const enrichedTaskMap = new Map<string, Task>();
    enrichedTasks.forEach((task) => {
      if (task.blockId) {
        enrichedTaskMap.set(task.blockId, task);
      }
    });

    if (
      enrichedTaskMap.size > 0 &&
      cacheGeneration === this.cacheGeneration &&
      this.memoryCache.tasks &&
      this.memoryCache.detailLevel === 'full'
    ) {
      const cachedMap = new Map<string, Task>();
      for (const task of this.memoryCache.tasks) {
        if (task.type === 'block' && task.blockId) {
          cachedMap.set(task.blockId, task);
        }
      }
      enrichedTaskMap.forEach((task, blockId) => {
        cachedMap.set(blockId, task);
      });
      this.setMemoryCache(Array.from(cachedMap.values()), Date.now(), 'full');
    }

    return enrichedTaskMap;
  }
  
  static async getTasksByBlockIds(
    blockIds: string[],
    useCache: boolean = false,
    scope?: TaskQueryScope,
    options: TaskFetchOptions = {}
  ): Promise<Map<string, Task>> {
    try {
      const normalizedScope = this.normalizeTaskQueryScope(scope);
      const useLiveDom = options.useLiveDom !== false;
      const normalizedIds = Array.from(new Set(blockIds.filter(id => typeof id === 'string' && id.length > 0)));
      if (normalizedIds.length === 0) {
        return new Map();
      }
      const scopedIds = await this.filterIncludedBlockIds(normalizedIds);
      if (scopedIds.length === 0) {
        return new Map();
      }

      if (useCache && options.forceFresh !== true) {
        const now = Date.now();
        if (
          this.memoryCache.tasks &&
          this.memoryCache.detailLevel === 'full' &&
          now - this.memoryCache.timestamp < this.MEMORY_CACHE_DURATION
        ) {
          const fromMemory = new Map<string, Task>();
          for (const blockId of scopedIds) {
            const task = this.memoryTaskByBlockId.get(blockId);
            if (task) {
              fromMemory.set(blockId, task);
            }
          }
          if (fromMemory.size === scopedIds.length) {
            return fromMemory;
          }
        }
      }

      const detailLevel = this.resolveTaskFetchDetailLevel(options);
      const cacheGeneration = this.cacheGeneration;
      const fetchKey = this.buildIncrementalTaskFetchKey(
        scopedIds,
        normalizedScope,
        useLiveDom,
        detailLevel,
        cacheGeneration
      );
      const inFlight = options.forceFresh === true
        ? undefined
        : this.incrementalTaskFetchPromises.get(fetchKey);
      if (inFlight) {
        return this.cloneTaskMapForSharedFetch(await inFlight);
      }

      const fetchPromise = this.fetchIncrementalTasksByBlockIds(
        scopedIds,
        normalizedScope,
        useLiveDom,
        detailLevel,
        cacheGeneration
      );
      if (options.forceFresh !== true) {
        this.incrementalTaskFetchPromises.set(fetchKey, fetchPromise);
      }

      try {
        return this.cloneTaskMapForSharedFetch(await fetchPromise);
      } finally {
        if (
          options.forceFresh !== true
          && this.incrementalTaskFetchPromises.get(fetchKey) === fetchPromise
        ) {
          this.incrementalTaskFetchPromises.delete(fetchKey);
        }
      }
    } catch (error) {
      handleError('Failed to get tasks in batch', error, { blockIds });
      return new Map();
    }
  }
}

// 获取块 DOM 数据
async function requestBlockDOM(
  id: BlockId
): Promise<BlockDOMResponse> {
  let data = {
    id: id,
  };
  let url = "/api/block/getBlockDOM";
  return request(url, data);
}

async function loadBlockDOMBatch(ids: string[]): Promise<Map<string, BlockDOMResponse>> {
  const result = new Map<string, BlockDOMResponse>();
  const fallbackIds = new Set<string>();

  const kernelBatchSize = 512;
  for (let index = 0; index < ids.length; index += kernelBatchSize) {
    const batchIds = ids.slice(index, index + kernelBatchSize);
    try {
      const response = await getKernelBlockDOMBatch(batchIds);
      const returnedIds = new Set<string>();
      for (const block of response.blocks || []) {
        if (!block || typeof block.id !== 'string' || typeof block.data?.dom !== 'string') continue;
        result.set(block.id, block.data as BlockDOMResponse);
        returnedIds.add(block.id);
      }
      for (const id of batchIds) {
        if (!returnedIds.has(id)) fallbackIds.add(id);
      }
    } catch (error) {
      log_debug('Kernel DOM batch unavailable; falling back to direct requests', { error });
      batchIds.forEach(id => fallbackIds.add(id));
    }
  }

  if (fallbackIds.size === 0) return result;

  const pendingIds = Array.from(fallbackIds);
  const maxConcurrent = Math.min(6, pendingIds.length);
  let nextIndex = 0;

  const worker = async (): Promise<void> => {
    while (nextIndex < pendingIds.length) {
      const id = pendingIds[nextIndex++];
      try {
        result.set(id, await requestBlockDOM(id));
      } catch (error) {
        log_debug('Failed to get block DOM', { id, error });
      }
    }
  };

  await Promise.all(Array.from({ length: maxConcurrent }, worker));
  return result;
}

export async function getBlockDOM(id: BlockId): Promise<BlockDOMResponse> {
  const normalizedId = normalizeBlockDOMIds([id])[0];
  if (!normalizedId) {
    throw new SiyuanApiError('/api/block/getBlockDOM', -1, 'A block ID is required');
  }

  const dom = (await getBlockDOMBatch([normalizedId])).get(normalizedId);
  if (!dom) {
    throw new SiyuanApiError('/api/block/getBlockDOM', -1, `Block DOM is unavailable: ${normalizedId}`);
  }
  return dom;
}

export async function getBlockDOMBatch(ids: string[]): Promise<Map<string, BlockDOMResponse>> {
  const uniqueIds = normalizeBlockDOMIds(ids);
  if (uniqueIds.length === 0) return new Map();

  const result = new Map<string, BlockDOMResponse>();
  const pendingById = new Map<string, Promise<BlockDOMResponse | undefined>>();
  const missingIds: string[] = [];
  const now = Date.now();
  pruneBlockDOMCache(now);

  for (const id of uniqueIds) {
    const cached = getCachedBlockDOM(id, now);
    if (cached) {
      result.set(id, cached);
      continue;
    }

    const inFlight = blockDOMInFlight.get(id);
    if (inFlight) {
      pendingById.set(id, inFlight);
      continue;
    }

    missingIds.push(id);
  }

  if (missingIds.length > 0) {
    for (const id of missingIds) {
      const domPromise = scheduleBlockDOMLoad(id);
      pendingById.set(id, domPromise);
      void domPromise.then(() => {
        if (blockDOMInFlight.get(id) === domPromise) {
          blockDOMInFlight.delete(id);
        }
      });
    }
  }

  await Promise.all(Array.from(pendingById, async ([id, promise]) => {
    const dom = await promise;
    if (dom) {
      result.set(id, dom);
    }
  }));

  return result;
}
