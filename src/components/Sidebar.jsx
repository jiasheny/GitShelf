import { formatBytes } from '../lib/format';
import { Icon } from './icons';
import { Menu } from './Menu';

export function Sidebar({ library, view, onView, onUpload, onNewFolder, onRenameFolder, onDeleteFolder, theme, onToggleTheme, onLogout }) {
  const count = (folder) => library.items.filter((item) => item.folder === folder).length;
  const total = library.items.reduce((sum, item) => sum + item.text.size + item.bundle.size, 0);
  const link = (value, icon, label, amount) => (
    <button type="button" class="nav-link" aria-current={view === value ? 'page' : undefined} onClick={() => onView(value)}>
      <Icon name={icon} /><span class="nav-label">{label}</span><span class="nav-count">{amount}</span>
    </button>
  );
  return (
    <aside class="sidebar">
      <div class="brand">GitShelf</div>
      <button type="button" class="btn btn-primary btn-wide" onClick={onUpload}><Icon name="upload" />上传文件</button>
      <nav aria-label="文件夹">
        {link(null, 'files', '全部文件', library.items.length)}
        {link('', 'inbox', '未归类', count(''))}
        <div class="nav-heading">
          <span>文件夹</span>
          <button type="button" class="icon-btn" aria-label="新建文件夹" title="新建文件夹" onClick={onNewFolder}><Icon name="plus" size={16} /></button>
        </div>
        {library.folders.map((folder) => (
          <div class="nav-row" key={folder}>
            {link(folder, 'folder', folder, count(folder))}
            <Menu
              label={`${folder} 的更多操作`}
              buttonClass="icon-btn"
              items={[
                { label: '重命名', onSelect: () => onRenameFolder(folder) },
                { label: '删除文件夹', danger: true, onSelect: () => onDeleteFolder(folder) },
              ]}
            >
              <Icon name="more" size={16} />
            </Menu>
          </div>
        ))}
        {library.folders.length === 0 && <p class="nav-empty">还没有文件夹</p>}
      </nav>
      <div class="sidebar-foot">
        <span>已用 {formatBytes(total)}</span>
        <button type="button" class="icon-btn" aria-label={theme === 'dark' ? '切换到浅色' : '切换到深色'} title={theme === 'dark' ? '切换到浅色' : '切换到深色'} onClick={onToggleTheme}><Icon name={theme === 'dark' ? 'sun' : 'moon'} /></button>
        <button type="button" class="icon-btn" aria-label="退出" title="退出" onClick={onLogout}><Icon name="logout" /></button>
      </div>
    </aside>
  );
}
