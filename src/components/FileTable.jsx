import { useEffect, useRef } from 'preact/hooks';
import { formatBytes, formatDate } from '../lib/format';
import { extensionOf } from '../lib/uploads';
import { Icon } from './icons';
import { Menu } from './Menu';

function TypeBadge({ filename }) {
  const extension = extensionOf(filename);
  return <span class={`type type-${extension}`}>{extension === 'docx' ? 'DOC' : extension.toUpperCase()}</span>;
}

function SortHeader({ column, label, sort, onSort, className }) {
  const active = sort.column === column;
  return (
    <th class={className} aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : 'none'}>
      <button type="button" onClick={() => onSort(column)}>
        {label}<span class={`sort-mark${active ? ' active' : ''}${active && sort.descending ? ' down' : ''}`}><Icon name={active ? 'chevron' : 'sort'} size={14} /></span>
      </button>
    </th>
  );
}

function JobRow({ job, onRetry, onCancel }) {
  const state = job.error ? 'error' : job.started_at ? 'running' : 'waiting';
  return (
    <tr>
      <td class="col-check" />
      <td class="col-name">
        <div class="name-cell">
          <TypeBadge filename={job.filename} />
          <div>
            <div class="file-name">{job.filename}</div>
            <div class="job-state">
              <span class={`status status-${state}`}>{{ error: '转换失败', running: '转换中', waiting: '排队中' }[state]}</span>
              {job.error && <span class="job-error">{job.error}</span>}
            </div>
          </div>
        </div>
      </td>
      <td class="col-number" />
      <td class="col-number" />
      <td class="col-date" />
      <td class="col-actions">
        <div class="row-actions">
          {job.error && <button type="button" class="btn btn-small" onClick={() => onRetry(job)}><Icon name="retry" size={16} />重试</button>}
          <button type="button" class="btn btn-small" onClick={() => onCancel(job)}>{job.error ? '移除' : '取消'}</button>
        </div>
      </td>
    </tr>
  );
}

export function FileTable({ items, jobs, selected, onSelect, showFolder, sort, onSort, onDownload, itemMenu, onRetry, onCancel }) {
  const anchor = useRef(null);
  const allBox = useRef(null);
  const chosen = items.filter((item) => selected.has(item.id)).length;
  useEffect(() => {
    if (allBox.current) allBox.current.indeterminate = chosen > 0 && chosen < items.length;
  }, [chosen, items.length]);

  // Shift-click selects everything between this row and the last one clicked.
  const toggle = (index, shiftKey) => {
    const next = new Set(selected);
    const on = !next.has(items[index].id);
    const from = shiftKey && anchor.current != null ? Math.min(anchor.current, items.length - 1) : index;
    for (let row = Math.min(from, index); row <= Math.max(from, index); row += 1) {
      if (on) next.add(items[row].id);
      else next.delete(items[row].id);
    }
    anchor.current = index;
    onSelect(next);
  };

  return (
    <table class="files">
      <thead>
        <tr>
          <th class="col-check">
            <input ref={allBox} type="checkbox" aria-label="全选" disabled={items.length === 0} checked={items.length > 0 && chosen === items.length} onChange={() => onSelect(chosen === items.length ? new Set() : new Set(items.map((item) => item.id)))} />
          </th>
          <SortHeader column="name" label="名称" className="col-name" sort={sort} onSort={onSort} />
          <SortHeader column="pages" label="页数" className="col-number" sort={sort} onSort={onSort} />
          <SortHeader column="size" label="大小" className="col-number" sort={sort} onSort={onSort} />
          <SortHeader column="updated" label="更新时间" className="col-date" sort={sort} onSort={onSort} />
          <th class="col-actions"><span class="visually-hidden">操作</span></th>
        </tr>
      </thead>
      <tbody>
        {jobs.map((job) => <JobRow key={job.id} job={job} onRetry={onRetry} onCancel={onCancel} />)}
        {items.map((item, index) => (
          <tr key={item.id} class={selected.has(item.id) ? 'selected' : ''}>
            <td class="col-check">
              <input type="checkbox" aria-label={`选择 ${item.name}`} checked={selected.has(item.id)} onClick={(event) => toggle(index, event.shiftKey)} />
            </td>
            <td class="col-name" onClick={(event) => toggle(index, event.shiftKey)}>
              <div class="name-cell">
                <TypeBadge filename={item.source} />
                <div>
                  <div class="file-name">{item.name}</div>
                  <div class="file-meta">
                    {showFolder && item.folder && <span>{item.folder}</span>}
                    <span class="meta-narrow">{formatBytes(item.bundle.size)}</span>
                    <span class="meta-narrow">{formatDate(item.updated_at)}</span>
                    {item.images > 0 && <span>{item.images} 张图</span>}
                    {item.ocr && <span>扫描识别</span>}
                  </div>
                </div>
              </div>
            </td>
            <td class="col-number">{item.pages ?? '—'}</td>
            <td class="col-number">{formatBytes(item.bundle.size)}</td>
            <td class="col-date">{formatDate(item.updated_at)}</td>
            <td class="col-actions">
              <div class="row-actions">
                <button type="button" class="btn btn-small" title={`只有文字的 Markdown，${formatBytes(item.text.size)}`} onClick={() => onDownload([item], 'text')}><Icon name="download" size={16} />纯文字</button>
                <button type="button" class="btn btn-small" title={`Markdown 和图片的压缩包，${formatBytes(item.bundle.size)}`} onClick={() => onDownload([item], 'bundle')}><Icon name="download" size={16} />带图片</button>
                <Menu label={`${item.name} 的更多操作`} buttonClass="icon-btn" items={itemMenu(item)}><Icon name="more" /></Menu>
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
