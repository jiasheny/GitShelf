import { strToU8, unzipSync, Zip, ZipPassThrough } from 'fflate';
import { readFile } from './github';
import { uniqueName } from './library';
import { runTask } from './tasks';

export function safeFilename(name) {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/, '') || '未命名';
}

function save(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Build a ZIP piece by piece, so a large selection isn't held in memory twice. */
function createArchive() {
  const chunks = [];
  let failure = null;
  const zip = new Zip((error, chunk) => {
    if (error) failure = error;
    else chunks.push(new Blob([chunk])); // blobs can live on disk, typed arrays can't
  });
  return {
    add(path, bytes) {
      const file = new ZipPassThrough(path);
      zip.add(file);
      file.push(bytes, true);
    },
    finish() {
      zip.end();
      if (failure) throw failure;
      return new Blob(chunks, { type: 'application/zip' });
    },
  };
}

export async function readBundle(item, onBytes) {
  const parts = [];
  for (const path of item.bundle.parts) parts.push(await readFile(path, onBytes));
  return parts;
}

export async function readBundleFiles(item, onBytes) {
  const bytes = new Uint8Array(await new Blob(await readBundle(item, onBytes)).arrayBuffer());
  const files = unzipSync(bytes);
  const markdownPath = Object.keys(files).find((path) => !path.startsWith('images/') && path.endsWith('.md'));
  const { [markdownPath]: markdown, ...images } = files;
  return { markdown, images };
}

/** format: 'text' (Markdown only) or 'bundle' (Markdown with images). */
export function downloadItems(items, format) {
  const single = items.length === 1;
  const title = single ? items[0].name : `${items.length} 个文件`;
  const total = items.reduce((sum, item) => sum + item[format].size, 0);
  return runTask({ kind: 'download', title, detail: '下载中' }, async (update) => {
    let received = 0;
    const onBytes = (count) => {
      received += count;
      update({ progress: Math.min(1, received / total) });
    };
    if (single) {
      const name = safeFilename(items[0].name);
      if (format === 'text') {
        save(new Blob([await readFile(items[0].text.path, onBytes)], { type: 'text/markdown' }), `${name}.md`);
      } else {
        save(new Blob(await readBundle(items[0], onBytes), { type: 'application/zip' }), `${name}.zip`);
      }
      return '已下载';
    }
    const archive = createArchive();
    const taken = new Set();
    for (const item of items) {
      const name = uniqueName(safeFilename(item.name), taken);
      if (format === 'text') {
        archive.add(`${name}.md`, await readFile(item.text.path, onBytes));
      } else {
        const { markdown, images } = await readBundleFiles(item, onBytes);
        archive.add(`${name}/${name}.md`, markdown || strToU8(''));
        for (const [path, bytes] of Object.entries(images)) archive.add(`${name}/${path}`, bytes);
      }
    }
    const day = new Date().toLocaleDateString('sv-SE');
    save(archive.finish(), `GitShelf ${day}（${items.length} 个文件）.zip`);
    return '已下载';
  });
}
