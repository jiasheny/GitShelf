import { useState } from 'preact/hooks';
import { clearFinishedTasks, isActive, tasks } from '../lib/tasks';
import { Icon } from './icons';

const VERBS = { upload: '上传', download: '下载', sync: '同步' };

export function TaskPanel() {
  const [folded, setFolded] = useState(false);
  const list = tasks.value;
  if (list.length === 0) return null;
  const active = list.filter(isActive).length;
  const failed = list.filter((task) => task.status === 'error').length;
  const summary = active ? `正在处理 ${active} 项` : failed ? `${failed} 项失败` : '全部完成';
  return (
    <section class="tasks" aria-label="传输任务">
      <header>
        <strong role="status">{summary}</strong>
        <button type="button" class={`icon-btn${folded ? ' flipped' : ''}`} aria-label={folded ? '展开' : '收起'} aria-expanded={!folded} onClick={() => setFolded(!folded)}><Icon name="chevron" /></button>
        <button type="button" class="icon-btn" aria-label="清除已结束的任务" title="清除已结束的任务" disabled={active === list.length} onClick={clearFinishedTasks}><Icon name="close" /></button>
      </header>
      {!folded && (
        <ul>
          {list.map((task) => (
            <li key={task.id} class={`task task-${task.status}`}>
              <div class="task-line">
                <span class="task-title" title={task.title}>{VERBS[task.kind]} {task.title}</span>
                {task.status === 'running' && <span class="task-percent">{Math.round(task.progress * 100)}%</span>}
              </div>
              {task.status === 'running' && <progress max="1" value={task.progress} aria-label={`${task.title} 进度`} />}
              <div class="task-detail">{task.detail}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
