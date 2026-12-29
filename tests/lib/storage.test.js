import { beforeEach, describe, expect, it, vi } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { FakeGithub, makeItem } from '../fakeGithub';

const PART = 15 * 1024 * 1024;
let github;
let api;

/** Load fresh modules, so signals and caches don't leak between tests. */
async function start(files) {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem('gitshelf_storage_repo', 'me/files');
  github = new FakeGithub({ 'library.json': { version: 1, folders: ['规范'], items: [] }, ...files });
  github.install();
  const [library, uploads, downloads, tasks, client] = await Promise.all([
    import('../../src/lib/library'), import('../../src/lib/uploads'), import('../../src/lib/downloads'),
    import('../../src/lib/tasks'), import('../../src/lib/github'),
  ]);
  client.setToken('t');
  api = { ...library, ...uploads, ...downloads, ...tasks };
  await api.refresh();
  expect(api.loadError.value).toBe('');
}

const file = (name, content = 'x') => new File([content], name);
const statuses = () => api.tasks.value.map((task) => task.status);

describe('batch upload', () => {
  beforeEach(() => start());

  it('uploads everything, queueing at most ten files per commit', async () => {
    await api.enqueueUploads(Array.from({ length: 12 }, (_, i) => ({ file: file(`${i}.md`, `#${i}`), folder: '规范' })));
    expect(new Set(statuses())).toEqual(new Set(['done']));
    expect(api.jobs.value).toHaveLength(12);
    expect(new Set(api.jobs.value.map((job) => job.batch)).size).toBe(2);
    for (const job of api.jobs.value) {
      expect(job.folder).toBe('规范');
      const stored = github.bytes(`${job.id}/00001`, `upload/${job.batch}`);
      expect(strFromU8(stored)).toBe(`#${job.filename.replace('.md', '')}`);
    }
    // Originals stay out of main, so they never pile up in its history.
    expect(github.files().every((path) => path === 'library.json' || path.startsWith('inbox/'))).toBe(true);
  });

  it('cuts large files into parts that add up to the original', async () => {
    await api.enqueueUploads([{ file: file('big.pdf', new Uint8Array(PART + 5)), folder: '' }]);
    const [job] = api.jobs.value;
    expect(job).toMatchObject({ parts: 2, size: PART + 5 });
    const sizes = ['00001', '00002'].map((part) => github.bytes(`${job.id}/${part}`, `upload/${job.batch}`).length);
    expect(sizes).toEqual([PART, 5]);
  }, 30_000);

  it('keeps going when one file fails', async () => {
    github.failBlob = ({ content }) => atob(content) === 'bad';
    await api.enqueueUploads(['a', 'bad', 'c'].map((text) => ({ file: file(`${text}.md`, text), folder: '' })));
    expect(statuses()).toEqual(['done', 'error', 'done']);
    expect(api.jobs.value.map((job) => job.filename).sort()).toEqual(['a.md', 'c.md']);
  });

  it('uploads files added while another batch is running', async () => {
    const first = api.enqueueUploads([{ file: file('a.md'), folder: '' }]);
    api.enqueueUploads([{ file: file('b.md'), folder: '' }]);
    await first;
    expect(api.jobs.value).toHaveLength(2);
  });

  it('explains rejected files', () => {
    expect(api.rejectReason(file('a.exe'))).toBe('格式不支持');
    expect(api.rejectReason(file('a.pdf', ''))).toBe('文件是空的');
    expect(api.rejectReason(file('A.PDF'))).toBe('');
    expect(api.rejectReason({ name: 'a.pdf', size: 501 * 1024 * 1024 })).toBe('超过 500 MB');
  });
});

describe('editing the library', () => {
  const twoItems = () => ({
    'library.json': { version: 1, folders: ['规范'], items: [makeItem('a'), makeItem('b')] },
    ...Object.fromEntries(['a', 'b'].flatMap((id) => [[`files/${id}/text.md`, id], [`files/${id}/bundle.001`, id]])),
  });

  it('renames, moves and deletes', async () => {
    await start(twoItems());
    await api.renameItem('a', '水泵');
    await api.moveItems(['a', 'b'], '规范');
    await api.deleteItems(['b']);
    expect(api.library.value.items).toEqual([expect.objectContaining({ id: 'a', name: '水泵', folder: '规范' })]);
    expect(github.files()).toEqual(['files/a/bundle.001', 'files/a/text.md', 'library.json']);
  });

  it('manages folders without losing files', async () => {
    await start(twoItems());
    await api.moveItems(['a'], '规范');
    await api.renameFolder('规范', '标准');
    expect(api.library.value.items.find((item) => item.id === 'a').folder).toBe('标准');
    await expect(api.createFolder('标准')).rejects.toThrow('同名');
    await api.deleteFolder('标准');
    expect(api.library.value.folders).toEqual([]);
    expect(api.library.value.items.map((item) => item.folder)).toEqual(['', '']);
  });

  it('re-applies an edit when the worker pushes first', async () => {
    await start(twoItems());
    github.beforePatch = () => {
      const library = github.json('library.json');
      library.items.push(makeItem('c'));
      github.commitFiles('main', { 'library.json': library });
    };
    await api.renameItem('a', '新名字');
    expect(github.json('library.json').items.map((item) => item.name)).toEqual(['新名字', 'b', 'c']);
  });
});

describe('queue', () => {
  const job = (id, extra) => ({ id, batch: 'batch', filename: `${id}.pdf`, size: 1, parts: 1, queued_at: '2026-01-01T00:00:00Z', ...extra });

  it('retries a failed job and removes the upload with the last cancelled one', async () => {
    await start({ 'inbox/one.json': job('one', { error: '坏了', failed_at: 'x', started_at: 'y' }), 'inbox/two.json': job('two') });
    github.commitFiles('upload/batch', { 'one/00001': 'x', 'two/00001': 'x' });
    await api.retryJobs([api.jobs.value.find((entry) => entry.id === 'one')]);
    const retried = github.json('inbox/one.json');
    expect(retried).not.toHaveProperty('error');
    expect(retried).not.toHaveProperty('started_at');
    expect(retried.queued_at > '2026-12').toBe(true);
    await api.cancelJob(api.jobs.value.find((entry) => entry.id === 'one'));
    expect(github.refs.has('upload/batch')).toBe(true);
    await api.cancelJob(api.jobs.value[0]);
    expect(github.refs.has('upload/batch')).toBe(false);
    expect(api.jobs.value).toEqual([]);
  });

  it('notices when nothing is working on old jobs', async () => {
    await start({ 'inbox/one.json': job('one') });
    expect(api.stalled.value).toBe(true);
    github.run = { status: 'in_progress' };
    await api.refresh();
    expect(api.stalled.value).toBe(false);
  });
});

describe('download', () => {
  let saved;

  beforeEach(async () => {
    const bundle = (name) => zipSync({ [`${name}.md`]: new Uint8Array(strToU8(`# ${name}\n![](images/a.jpg)`)), 'images/a.jpg': Uint8Array.of(1, 2) });
    const a = bundle('甲');
    await start({
      'library.json': { version: 1, folders: [], items: [] },
      'files/a/text.md': '甲文', 'files/b/text.md': '乙文',
      'files/a/bundle.001': a.slice(0, 40), 'files/a/bundle.002': a.slice(40), 'files/b/bundle.001': bundle('乙'),
    });
    saved = null;
    let blob;
    URL.createObjectURL = (value) => { blob = value; return 'blob:x'; };
    URL.revokeObjectURL = () => {};
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click() { saved = { name: this.download, blob }; });
  });
  const items = () => [
    makeItem('a', { name: '甲/1', bundle: { parts: ['files/a/bundle.001', 'files/a/bundle.002'], size: 1 } }),
    makeItem('b', { name: '甲/1' }),
  ];
  const bytes = () => new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result));
    reader.readAsArrayBuffer(saved.blob);
  });

  it('saves one file under its current name', async () => {
    await api.downloadItems([items()[0]], 'text');
    expect(statuses()).toEqual(['done']);
    expect(saved.name).toBe('甲-1.md');
    expect(strFromU8(await bytes())).toBe('甲文');
  });

  it('rejoins a split bundle', async () => {
    await api.downloadItems([items()[0]], 'bundle');
    expect(saved.name).toBe('甲-1.zip');
    expect(Object.keys(unzipSync(await bytes())).sort()).toEqual(['images/a.jpg', '甲.md']);
  });

  it('packs several files into one archive without name clashes', async () => {
    await api.downloadItems(items(), 'text');
    expect(Object.keys(unzipSync(await bytes()))).toEqual(['甲-1.md', '甲-1 (2).md']);
    await api.downloadItems(items(), 'bundle');
    expect(statuses()).toEqual(['done', 'done']);
    const files = unzipSync(await bytes());
    expect(Object.keys(files)).toEqual(['甲-1/甲-1.md', '甲-1/images/a.jpg', '甲-1 (2)/甲-1 (2).md', '甲-1 (2)/images/a.jpg']);
    expect(strFromU8(files['甲-1 (2)/甲-1 (2).md'])).toContain('# 乙');
  });

  it('shows the reason when a download fails', async () => {
    await api.downloadItems([makeItem('missing')], 'text');
    expect(api.tasks.value[0]).toMatchObject({ status: 'error', detail: expect.stringContaining('找不到') });
  });
});
