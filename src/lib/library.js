/** Shared state of the storage repository, and every edit the page can make to it. */
import { computed, signal } from '@preact/signals';
import {
  commitChange, deleteEntry, deleteUploadBranch, jsonEntry, latestRun, readHead, readJsonBlob, readTree,
} from './github';

const STALLED_AFTER_MS = 2 * 60 * 1000;

export const library = signal(null); // { folders, items }
export const jobs = signal([]);
export const loadError = signal('');
export const stalled = signal(false);
export const pendingJobs = computed(() => jobs.value.filter((job) => !job.error));

let headSha = '';
let librarySha = '';
let jobCache = new Map();
let refreshing = null;

export function resetLibrary() {
  library.value = null;
  jobs.value = [];
  loadError.value = '';
  stalled.value = false;
  headSha = '';
  librarySha = '';
  jobCache = new Map();
}

async function load() {
  const head = await readHead();
  if (head !== headSha) {
    const root = await readTree(head);
    const find = (path) => root.find((entry) => entry.path === path)?.sha;
    const nextLibrarySha = find('library.json');
    if (!nextLibrarySha) throw new Error('存储仓库里没有 library.json，请检查仓库是否选对。');
    const inbox = find('inbox') ? await readTree(find('inbox')) : [];
    const jobFiles = inbox.filter((entry) => entry.path.endsWith('.json'));
    const [nextLibrary, nextJobs] = await Promise.all([
      nextLibrarySha === librarySha ? library.value : readJsonBlob(nextLibrarySha),
      Promise.all(jobFiles.map(async ({ sha }) => [sha, jobCache.get(sha) || await readJsonBlob(sha)])),
    ]);
    jobCache = new Map(nextJobs);
    library.value = nextLibrary;
    jobs.value = nextJobs.map(([, job]) => job).sort((a, b) => a.queued_at.localeCompare(b.queued_at));
    librarySha = nextLibrarySha;
    headSha = head;
  }
  await checkStalled();
}

/** Notice jobs that nothing is working on, for example after a cancelled run. */
async function checkStalled() {
  const newest = Math.max(0, ...pendingJobs.value.map((job) => Date.parse(job.queued_at)));
  if (!newest || Date.now() - newest < STALLED_AFTER_MS) {
    stalled.value = false;
    return;
  }
  try {
    const run = await latestRun();
    stalled.value = !run || run.status === 'completed';
  } catch (error) {
    if (error.status !== 403 && error.status !== 404) throw error;
    stalled.value = false; // the token has no Actions permission, so there is no way to tell
  }
}

export function refresh() {
  refreshing ||= load()
    .then(() => { loadError.value = ''; })
    .catch((error) => { loadError.value = error.message; })
    .finally(() => { refreshing = null; });
  return refreshing;
}

async function change(message, build) {
  await commitChange(message, build);
  await refreshing; // a refresh already under way may have read the older state
  await refresh();
}

// --- Names ---
/** Return `name`, or `name (2)`, `name (3)`… when it is taken. Adds the result to `taken`. */
export function uniqueName(name, taken) {
  let candidate = name;
  for (let index = 2; taken.has(candidate.toLowerCase()); index += 1) candidate = `${name} (${index})`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

// --- Files ---
export function renameItem(id, name) {
  return change(`rename: ${name}`, ({ library: lib }) => {
    const item = lib.items.find((entry) => entry.id === id);
    if (!item) throw new Error('这个文件已经不在了。');
    item.name = name;
    return [];
  });
}

export function moveItems(ids, folder) {
  return change(`move ${ids.length} file(s)`, ({ library: lib }) => {
    if (folder && !lib.folders.includes(folder)) throw new Error('目标文件夹已经不在了。');
    for (const item of lib.items) if (ids.includes(item.id)) item.folder = folder;
    return [];
  });
}

export function deleteItems(ids) {
  return change(`delete ${ids.length} file(s)`, ({ library: lib }) => {
    const doomed = lib.items.filter((item) => ids.includes(item.id));
    lib.items = lib.items.filter((item) => !ids.includes(item.id));
    return doomed.flatMap((item) => [item.text.path, ...item.bundle.parts]).map(deleteEntry);
  });
}

// --- Folders ---
export function createFolder(name) {
  return change(`new folder: ${name}`, ({ library: lib }) => {
    if (lib.folders.includes(name)) throw new Error('已经有同名文件夹了。');
    lib.folders.push(name);
    return [];
  });
}

export function renameFolder(from, to) {
  return change(`rename folder: ${to}`, ({ library: lib }) => {
    if (lib.folders.includes(to)) throw new Error('已经有同名文件夹了。');
    lib.folders = lib.folders.map((folder) => (folder === from ? to : folder));
    for (const item of lib.items) if (item.folder === from) item.folder = to;
    return [];
  });
}

/** Remove a folder. Its files stay and become unfiled. */
export function deleteFolder(name) {
  return change(`delete folder: ${name}`, ({ library: lib }) => {
    lib.folders = lib.folders.filter((folder) => folder !== name);
    for (const item of lib.items) if (item.folder === name) item.folder = '';
    return [];
  });
}

// --- Queue ---
export function queueJobs(newJobs) {
  return change(`queue ${newJobs.length} file(s)`, () => (
    newJobs.map((job) => jsonEntry(`inbox/${job.id}.json`, job))
  ));
}

/** Put jobs back in the queue. Committing to inbox/ starts the conversion workflow. */
export function retryJobs(list) {
  return change(`retry ${list.length} file(s)`, ({ inbox }) => list
    .filter((job) => inbox.includes(`${job.id}.json`))
    .map(({ error, failed_at, started_at, ...job }) => (
      jsonEntry(`inbox/${job.id}.json`, { ...job, queued_at: new Date().toISOString() })
    )));
}

export async function cancelJob(job) {
  await change(`cancel: ${job.filename}`, ({ inbox }) => (
    inbox.includes(`${job.id}.json`) ? [deleteEntry(`inbox/${job.id}.json`)] : []
  ));
  if (!jobs.value.some((other) => other.batch === job.batch)) await deleteUploadBranch(job.batch);
}
