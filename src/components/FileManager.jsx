import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { downloadItems, readBundleFiles } from '../lib/downloads';
import {
  cancelJob, createFolder, deleteFolder, deleteItems, jobs, library, loadError, moveItems,
  pendingJobs, refresh, renameFolder, renameItem, retryJobs, stalled,
} from '../lib/library';
import { runTask } from '../lib/tasks';
import { ACCEPTED, enqueueUploads, filesFromDrop, isUploading, rejectReason } from '../lib/uploads';
import { ConfirmDialog, DuplicateDialog, MoveDialog, NameDialog } from './Dialog';
import { FileTable } from './FileTable';
import { Icon } from './icons';
import { Menu } from './Menu';
import { Sidebar } from './Sidebar';
import { TaskPanel } from './TaskPanel';

const SORTERS = {
  name: (a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
  pages: (a, b) => (a.pages || 0) - (b.pages || 0),
  size: (a, b) => a.bundle.size - b.bundle.size,
  updated: (a, b) => a.updated_at.localeCompare(b.updated_at),
};

function usePolling() {
  const busy = pendingJobs.value.length > 0;
  useEffect(() => {
    const tick = () => { if (!document.hidden) refresh(); };
    tick();
    const timer = setInterval(tick, busy ? 10_000 : 60_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [busy]);
}

/** Accept files dropped anywhere in the window. */
function useWindowDrop(onFiles) {
  const [over, setOver] = useState(false);
  const handler = useRef(onFiles);
  handler.current = onFiles;
  useEffect(() => {
    let depth = 0;
    const hasFiles = (event) => event.dataTransfer?.types.includes('Files');
    const listeners = {
      dragenter: (event) => { if (hasFiles(event)) { depth += 1; setOver(true); } },
      dragover: (event) => { if (hasFiles(event)) event.preventDefault(); },
      dragleave: (event) => {
        if (!hasFiles(event)) return;
        depth -= 1;
        if (depth <= 0) { depth = 0; setOver(false); }
      },
      drop: async (event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        depth = 0;
        setOver(false);
        handler.current(await filesFromDrop(event.dataTransfer));
      },
    };
    for (const [name, listener] of Object.entries(listeners)) window.addEventListener(name, listener);
    return () => {
      for (const [name, listener] of Object.entries(listeners)) window.removeEventListener(name, listener);
    };
  }, []);
  return over;
}

export function FileManager({ theme, onToggleTheme, onLogout }) {
  const [view, setView] = useState(null); // null = all files, '' = unfiled, otherwise a folder
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState({ column: 'updated', descending: true });
  const [selection, setSelection] = useState(new Set());
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  const picker = useRef(null);
  usePolling();

  useEffect(() => {
    const warn = (event) => { if (isUploading()) event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  const lib = library.value;
  useEffect(() => {
    if (view && lib && !lib.folders.includes(view)) setView(null);
  }, [lib, view]);

  const visible = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (...texts) => words.every((word) => texts.some((text) => text.toLowerCase().includes(word)));
    const inView = (folder) => view === null || folder === view;
    const items = (lib?.items || [])
      .filter((item) => inView(item.folder) && matches(item.name, item.source, item.folder))
      .sort(SORTERS[sort.column]);
    if (sort.descending) items.reverse();
    return { items, jobs: jobs.value.filter((job) => inView(job.folder || '') && matches(job.filename)) };
  }, [lib, jobs.value, view, query, sort]);

  // Only rows on screen count as selected, so a bulk action never touches hidden files.
  const selectedItems = visible.items.filter((item) => selection.has(item.id));
  const selected = new Set(selectedItems.map((item) => item.id));

  const upload = (files) => {
    if (!lib || files.length === 0) return;
    const queued = (file) => jobs.value.some((job) => job.filename === file.name && job.size === file.size);
    const reasonFor = (file) => rejectReason(file) || (queued(file) ? '已经在列表里等待处理' : '');
    const accepted = files.filter((file) => !reasonFor(file));
    const rejected = files.filter(reasonFor);
    setNotice(rejected.length
      ? `${rejected.length} 个文件没有上传：${rejected.slice(0, 5).map((file) => `${file.name}（${reasonFor(file)}）`).join('、')}${rejected.length > 5 ? '…' : ''}`
      : '');
    const folder = view || '';
    const existing = new Map(lib.items.map((item) => [item.source.toLowerCase(), item.id]));
    const duplicates = accepted.filter((file) => existing.has(file.name.toLowerCase()));
    const start = (choice) => {
      const entries = accepted
        .filter((file) => choice !== 'skip' || !duplicates.includes(file))
        .map((file) => ({
          file,
          folder,
          replaces: choice === 'replace' ? existing.get(file.name.toLowerCase()) : undefined,
        }));
      enqueueUploads(entries);
    };
    if (duplicates.length === 0) start('keep');
    else setDialog({ type: 'duplicate', names: duplicates.map((file) => file.name), onSubmit: start });
  };
  const dragging = useWindowDrop(upload);

  const attempt = async (action) => {
    setNotice('');
    try {
      await action();
    } catch (error) {
      setNotice(error.message);
    }
  };

  const syncToObsidian = async (items) => {
    const { syncBookToObsidian } = await import('../lib/obsidianSync');
    for (const item of items) {
      await runTask({ kind: 'sync', title: item.name, detail: '读取文件' }, async (update) => {
        let received = 0;
        const { markdown, images } = await readBundleFiles(item, (count) => {
          received += count;
          update({ progress: (received / item.bundle.size) * 0.4 });
        });
        const result = await syncBookToObsidian(
          { bookId: item.id, title: item.name, markdown: new TextDecoder().decode(markdown), images },
          ({ message, percent }) => update({ detail: message, progress: 0.4 + percent * 0.006 }),
        );
        return result.changed ? `已存到 ${result.notePath}` : '已经是最新';
      });
    }
  };

  const askMove = (items) => setDialog({ type: 'move', items });
  const askDelete = (items) => setDialog({ type: 'delete', items });
  const itemMenu = (item) => [
    { label: '重命名', onSelect: () => setDialog({ type: 'rename', item }) },
    { label: '移动到文件夹', onSelect: () => askMove([item]) },
    { label: '同步到 Obsidian', onSelect: () => syncToObsidian([item]) },
    null,
    { label: '删除', danger: true, onSelect: () => askDelete([item]) },
  ];

  const close = () => setDialog(null);
  const failedJobs = visible.jobs.filter((job) => job.error);
  const empty = lib && visible.items.length === 0 && visible.jobs.length === 0;
  const title = view === null ? '全部文件' : view || '未归类';

  if (!lib) {
    return (
      <main class="loading">
        {loadError.value ? (
          <>
            <p class="form-error" role="alert">{loadError.value}</p>
            <div class="row-actions">
              <button type="button" class="btn" onClick={refresh}>再试一次</button>
              <button type="button" class="btn" onClick={onLogout}>重新登录</button>
            </div>
          </>
        ) : <p role="status">正在读取文件…</p>}
      </main>
    );
  }

  return (
    <div class="layout">
      <Sidebar
        library={lib}
        view={view}
        onView={setView}
        onUpload={() => picker.current.click()}
        onNewFolder={() => setDialog({ type: 'new-folder' })}
        onRenameFolder={(folder) => setDialog({ type: 'rename-folder', folder })}
        onDeleteFolder={(folder) => setDialog({ type: 'delete-folder', folder })}
        theme={theme}
        onToggleTheme={onToggleTheme}
        onLogout={onLogout}
      />
      <main class="content">
        <header class="toolbar">
          <h1>{title}</h1>
          <label class="search">
            <Icon name="search" />
            <input type="search" value={query} onInput={(event) => setQuery(event.target.value)} placeholder="搜索文件名" aria-label="搜索文件名" />
          </label>
        </header>

        {loadError.value && <p class="banner banner-error" role="alert">{loadError.value}</p>}
        {notice && <p class="banner banner-error" role="alert"><span>{notice}</span><button type="button" class="icon-btn" aria-label="关闭提示" onClick={() => setNotice('')}><Icon name="close" size={16} /></button></p>}
        {stalled.value && (
          <p class="banner" role="status">
            <span>有 {pendingJobs.value.length} 个文件在排队，但转换没有在运行。</span>
            <button type="button" class="btn btn-small" onClick={() => attempt(() => retryJobs(pendingJobs.value))}>重新开始</button>
          </p>
        )}
        {failedJobs.length > 1 && (
          <p class="banner"><span>{failedJobs.length} 个文件转换失败。</span><button type="button" class="btn btn-small" onClick={() => attempt(() => retryJobs(failedJobs))}>全部重试</button></p>
        )}

        {selectedItems.length > 0 && (
          <div class="selection" role="toolbar" aria-label="批量操作">
            <button type="button" class="icon-btn" aria-label="取消选择" title="取消选择" onClick={() => setSelection(new Set())}><Icon name="close" /></button>
            <strong>已选 {selectedItems.length} 个</strong>
            <button type="button" class="btn btn-small" onClick={() => downloadItems(selectedItems, 'text')}><Icon name="download" size={16} />下载纯文字</button>
            <button type="button" class="btn btn-small" onClick={() => downloadItems(selectedItems, 'bundle')}><Icon name="download" size={16} />下载带图片</button>
            <button type="button" class="btn btn-small" onClick={() => askMove(selectedItems)}>移动</button>
            <Menu
              label="更多批量操作"
              buttonClass="icon-btn"
              items={[
                { label: '同步到 Obsidian', onSelect: () => syncToObsidian(selectedItems) },
                { label: '删除', danger: true, onSelect: () => askDelete(selectedItems) },
              ]}
            >
              <Icon name="more" />
            </Menu>
          </div>
        )}

        {empty ? (
          <div class="empty">
            {query ? <p>没有找到「{query}」</p> : (
              <>
                <p>把 PDF、EPUB、Word 或 Markdown 拖到这里</p>
                <p class="muted">可以一次拖多个文件，也可以拖整个文件夹</p>
                <button type="button" class="btn btn-primary" onClick={() => picker.current.click()}><Icon name="upload" />选择文件</button>
              </>
            )}
          </div>
        ) : (
          <FileTable
            items={visible.items}
            jobs={visible.jobs}
            selected={selected}
            onSelect={setSelection}
            showFolder={view === null}
            sort={sort}
            onSort={(column) => setSort((old) => ({ column, descending: old.column === column ? !old.descending : column !== 'name' }))}
            onDownload={downloadItems}
            itemMenu={itemMenu}
            onRetry={(job) => attempt(() => retryJobs([job]))}
            onCancel={(job) => attempt(() => cancelJob(job))}
          />
        )}
      </main>

      <input
        ref={picker}
        type="file"
        multiple
        hidden
        accept={ACCEPTED.map((extension) => `.${extension}`).join(',')}
        onChange={(event) => {
          upload([...event.target.files]);
          event.target.value = '';
        }}
      />
      {dragging && <div class="drop-overlay"><p>松手上传到「{view || '未归类'}」</p></div>}
      <TaskPanel />

      {dialog?.type === 'duplicate' && <DuplicateDialog names={dialog.names} onSubmit={dialog.onSubmit} onClose={close} />}
      {dialog?.type === 'rename' && <NameDialog title="重命名" initial={dialog.item.name} submitLabel="保存" onSubmit={(name) => renameItem(dialog.item.id, name)} onClose={close} />}
      {dialog?.type === 'new-folder' && <NameDialog title="新建文件夹" submitLabel="新建" onSubmit={createFolder} onClose={close} />}
      {dialog?.type === 'rename-folder' && <NameDialog title="重命名文件夹" initial={dialog.folder} submitLabel="保存" onSubmit={(name) => renameFolder(dialog.folder, name)} onClose={close} />}
      {dialog?.type === 'move' && (
        <MoveDialog
          count={dialog.items.length}
          folders={lib.folders}
          current={dialog.items[0].folder}
          onSubmit={async (folder) => {
            await moveItems(dialog.items.map((item) => item.id), folder);
            setSelection(new Set());
          }}
          onClose={close}
        />
      )}
      {dialog?.type === 'delete' && (
        <ConfirmDialog
          title={`删除 ${dialog.items.length} 个文件？`}
          message={dialog.items.length === 1 ? `「${dialog.items[0].name}」会从列表里删除。` : '选中的文件会从列表里删除。'}
          submitLabel="删除"
          danger
          onSubmit={async () => {
            await deleteItems(dialog.items.map((item) => item.id));
            setSelection(new Set());
          }}
          onClose={close}
        />
      )}
      {dialog?.type === 'delete-folder' && (
        <ConfirmDialog
          title={`删除文件夹「${dialog.folder}」？`}
          message="里面的文件不会删除，会变成未归类。"
          submitLabel="删除文件夹"
          danger
          onSubmit={() => deleteFolder(dialog.folder)}
          onClose={close}
        />
      )}
    </div>
  );
}
