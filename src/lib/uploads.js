/** Batch upload queue: files go up in small groups, each group queued with one commit. */
import { createUploadBranch, deleteUploadBranch, uploadBlob } from './github';
import { queueJobs } from './library';
import { addTask, tasks, updateTask } from './tasks';

const MB = 1024 * 1024;
export const PART_SIZE = 15 * MB;
export const ACCEPTED = ['pdf', 'epub', 'docx', 'md'];
const GROUP_SIZE = 10;
const PARALLEL_UPLOADS = 3;

const queue = [];
let working = false;

export const extensionOf = (name) => name.slice(name.lastIndexOf('.') + 1).toLowerCase();

/** Explain why a file can't be uploaded, or return ''. */
export function rejectReason(file) {
  const extension = extensionOf(file.name);
  if (!ACCEPTED.includes(extension)) return '格式不支持';
  if (file.size === 0) return '文件是空的';
  const limit = extension === 'pdf' ? 500 : 100;
  return file.size > limit * MB ? `超过 ${limit} MB` : '';
}

const newId = () => crypto.randomUUID();

async function uploadFile(entry) {
  const count = Math.ceil(entry.file.size / PART_SIZE);
  const parts = [];
  updateTask(entry.task, { status: 'running', detail: '上传中' });
  for (let index = 0; index < count; index += 1) {
    const slice = entry.file.slice(index * PART_SIZE, (index + 1) * PART_SIZE);
    const sha = await uploadBlob(slice, (fraction) => {
      updateTask(entry.task, { progress: (index * PART_SIZE + slice.size * fraction) / entry.file.size });
    });
    parts.push({ path: `${entry.id}/${String(index + 1).padStart(5, '0')}`, sha });
  }
  updateTask(entry.task, { progress: 1, detail: '等待同组文件传完' });
  return parts;
}

async function uploadGroup(group) {
  const uploaded = [];
  const remaining = [...group];
  const next = async () => {
    for (let entry = remaining.shift(); entry; entry = remaining.shift()) {
      try {
        uploaded.push({ entry, parts: await uploadFile(entry) });
      } catch (error) {
        updateTask(entry.task, { status: 'error', detail: error.message });
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_UPLOADS }, next));
  if (uploaded.length === 0) return;

  const batch = newId();
  const finish = (patch) => uploaded.forEach(({ entry }) => updateTask(entry.task, patch));
  try {
    await createUploadBranch(batch, uploaded.flatMap(({ parts }) => parts));
    const queuedAt = new Date().toISOString();
    try {
      await queueJobs(uploaded.map(({ entry, parts }) => ({
        id: entry.id,
        batch,
        filename: entry.file.name,
        size: entry.file.size,
        parts: parts.length,
        folder: entry.folder,
        ...(entry.replaces ? { replaces: entry.replaces } : {}),
        queued_at: queuedAt,
      })));
    } catch (error) {
      await deleteUploadBranch(batch);
      throw error;
    }
    finish({ status: 'done', detail: '已上传，排队转换' });
  } catch (error) {
    finish({ status: 'error', detail: error.message });
  }
}

/** Queue files. Each entry is `{ file, folder, replaces? }`. */
export async function enqueueUploads(entries) {
  for (const entry of entries) {
    const task = addTask({ kind: 'upload', title: entry.file.name, detail: '等待上传' });
    queue.push({ ...entry, id: newId(), task });
  }
  if (working) return;
  working = true;
  try {
    while (queue.length) await uploadGroup(queue.splice(0, GROUP_SIZE));
  } finally {
    working = false;
  }
}

export const isUploading = () => tasks.value.some((task) => (
  task.kind === 'upload' && (task.status === 'waiting' || task.status === 'running')
));

// --- Collecting dropped files ---
const readEntries = (reader) => new Promise((resolve, reject) => { reader.readEntries(resolve, reject); });
const entryFile = (entry) => new Promise((resolve, reject) => { entry.file(resolve, reject); });

async function walk(entry) {
  if (entry.isFile) return [await entryFile(entry)];
  const reader = entry.createReader();
  const files = [];
  // readEntries returns at most 100 entries at a time.
  for (let batch = await readEntries(reader); batch.length; batch = await readEntries(reader)) {
    for (const child of batch) files.push(...await walk(child));
  }
  return files;
}

/** Files from a drop, including everything inside dropped folders. */
export async function filesFromDrop(dataTransfer) {
  // Entries must be taken before the first await: the browser empties the list afterwards.
  const entries = [...dataTransfer.items].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
  if (entries.length === 0) return [...dataTransfer.files];
  return (await Promise.all(entries.map(walk))).flat();
}
