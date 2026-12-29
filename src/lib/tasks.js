/** Uploads, downloads and syncs shown in the transfer panel. */
import { signal } from '@preact/signals';

export const tasks = signal([]);
let nextId = 0;

/** status: waiting | running | done | error */
export function addTask(task) {
  nextId += 1;
  const id = nextId;
  tasks.value = [...tasks.value, { id, status: 'waiting', progress: 0, detail: '', ...task }];
  return id;
}

export function updateTask(id, patch) {
  tasks.value = tasks.value.map((task) => (task.id === id ? { ...task, ...patch } : task));
}

export function clearFinishedTasks() {
  tasks.value = tasks.value.filter((task) => task.status === 'waiting' || task.status === 'running');
}

export const isActive = (task) => task.status === 'waiting' || task.status === 'running';

/** Run async work as a task. Failures stay visible in the panel. */
export async function runTask(task, work) {
  const id = addTask({ ...task, status: 'running' });
  try {
    const detail = await work((patch) => updateTask(id, patch));
    updateTask(id, { status: 'done', progress: 1, detail: detail || '已完成' });
  } catch (error) {
    updateTask(id, { status: 'error', detail: error.message });
  }
}
