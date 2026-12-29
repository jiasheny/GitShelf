/** Everything that talks to api.github.com: token, requests, blobs and commits. */
const API = 'https://api.github.com';
const TOKEN_KEY = 'gitshelf_token';
const REPO_KEY = 'gitshelf_storage_repo';
const DEFAULT_STORAGE_NAME = 'gitshelf-files';
const MAX_COMMIT_ATTEMPTS = 5;
const MAX_RATE_LIMIT_WAITS = 4;

export class GithubError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// --- Token ---
let token = '';

export function getToken() {
  if (!token) token = localStorage.getItem(TOKEN_KEY) || '';
  return token;
}

export function setToken(value, { remember = false } = {}) {
  token = value;
  if (remember) localStorage.setItem(TOKEN_KEY, value);
  else localStorage.removeItem(TOKEN_KEY);
}

export function clearToken() {
  token = '';
  localStorage.removeItem(TOKEN_KEY);
}

// --- Storage repository ---
export function getRepo() {
  const saved = localStorage.getItem(REPO_KEY);
  if (saved) return saved;
  const owner = window.location.hostname.match(/^([^.]+)\.github\.io$/)?.[1];
  return owner ? `${owner}/${DEFAULT_STORAGE_NAME}` : '';
}

export function setRepo(value) {
  localStorage.setItem(REPO_KEY, value);
}

const repoPath = (path) => `/repos/${getRepo()}${path}`;

// --- Requests ---
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function errorMessage(status, detail) {
  if (status === 401) return '令牌无效或已过期，请重新登录。';
  if (status === 403) return `GitHub 拒绝了这次操作，可能是令牌权限不够：${detail}`;
  if (status === 404) return '找不到内容，或者令牌没有这个仓库的权限。';
  return `GitHub 返回错误 ${status}：${detail}`;
}

function detailOf(text) {
  try {
    return JSON.parse(text).message || text;
  } catch {
    return text.slice(0, 200);
  }
}

/** Seconds to wait when a response is a rate limit, otherwise null. */
function rateLimitDelay(status, detail, header) {
  if (status !== 403 && status !== 429) return null;
  const retryAfter = Number(header('retry-after'));
  if (retryAfter > 0) return retryAfter;
  if (header('x-ratelimit-remaining') === '0') {
    return Math.max(1, Number(header('x-ratelimit-reset')) - Date.now() / 1000);
  }
  return status === 429 || /secondary rate limit/i.test(detail) ? 60 : null;
}

async function request(path, { headers, ...options } = {}) {
  const url = `${API}${path}`;
  if (new URL(url).origin !== API) throw new Error('Token must only be sent to api.github.com');
  for (let waits = 0; ; waits += 1) {
    const response = await fetch(url, {
      cache: 'no-store',
      ...options,
      headers: {
        Authorization: `Bearer ${getToken()}`,
        Accept: 'application/vnd.github+json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
    });
    if (response.ok) return response;
    const detail = detailOf(await response.text());
    const delay = rateLimitDelay(response.status, detail, (name) => response.headers.get(name));
    // A primary limit can be an hour away: report that instead of appearing to hang.
    if (delay == null || delay > 120 || waits >= MAX_RATE_LIMIT_WAITS) {
      throw new GithubError(
        delay == null
          ? errorMessage(response.status, detail)
          : `GitHub 请求次数到上限了，约 ${Math.ceil(delay / 60)} 分钟后再试。`,
        response.status,
      );
    }
    await sleep(delay * 1000);
  }
}

export async function githubApi(path, options) {
  const response = await request(path, options);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

const post = (path, body, method = 'POST') => githubApi(repoPath(path), { method, body: JSON.stringify(body) });

export async function verifyAccess() {
  const repo = await githubApi(repoPath(''));
  if (!repo.permissions?.push) throw new Error('这个令牌只能读取，请给它 Contents 读写权限。');
}

// --- Reading ---
const RAW = { Accept: 'application/vnd.github.raw+json' };

export async function readHead() {
  // no-cache revalidates with the ETag, and unchanged answers don't use up the rate limit.
  const ref = await githubApi(repoPath('/git/ref/heads/main'), { cache: 'no-cache' });
  return ref.object.sha;
}

export async function readTree(sha) {
  return (await githubApi(repoPath(`/git/trees/${sha}`))).tree;
}

export async function readJsonBlob(sha) {
  return (await request(repoPath(`/git/blobs/${sha}`), { headers: RAW })).json();
}

export async function latestRun() {
  const result = await githubApi(repoPath('/actions/workflows/convert.yml/runs?per_page=1'), { cache: 'no-cache' });
  return result.workflow_runs[0] || null;
}

/** Download one stored file, reporting bytes as they arrive. */
export async function readFile(path, onBytes = () => {}) {
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  const response = await request(repoPath(`/contents/${encoded}?ref=main`), { headers: RAW });
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    onBytes(value.length);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

// --- Writing ---
function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
    reader.onerror = () => reject(new Error('读取文件失败，文件可能被移动或删除了。'));
    reader.readAsDataURL(blob);
  });
}

/** One upload attempt over XHR, because fetch can't report upload progress. */
function sendBlob(content, onFraction) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API}${repoPath('/git/blobs')}`);
    xhr.setRequestHeader('Authorization', `Bearer ${getToken()}`);
    xhr.setRequestHeader('Accept', 'application/vnd.github+json');
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onFraction(event.loaded / event.total);
    };
    xhr.onerror = () => reject(new GithubError('网络中断，上传没有完成。', 0));
    xhr.onload = () => {
      if (xhr.status === 201) {
        resolve(JSON.parse(xhr.responseText).sha);
        return;
      }
      const detail = detailOf(xhr.responseText);
      const error = new GithubError(errorMessage(xhr.status, detail), xhr.status);
      error.retryAfter = rateLimitDelay(xhr.status, detail, (name) => xhr.getResponseHeader(name));
      reject(error);
    };
    xhr.send(JSON.stringify({ content, encoding: 'base64' }));
  });
}

/** Upload one part, retrying dropped connections, server errors and rate limits. */
export async function uploadBlob(blob, onFraction = () => {}) {
  const content = await toBase64(blob);
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await sendBlob(content, onFraction);
    } catch (error) {
      const temporary = error.status === 0 || error.status >= 500 || (error.retryAfter && error.retryAfter <= 120);
      if (!temporary || attempt >= 4) throw error;
      onFraction(0);
      await sleep((error.retryAfter || 2 ** attempt) * 1000);
    }
  }
}

const blobEntry = (path, sha) => ({ path, mode: '100644', type: 'blob', sha });
export const deleteEntry = (path) => blobEntry(path, null);
export const jsonEntry = (path, data) => ({
  path, mode: '100644', type: 'blob', content: `${JSON.stringify(data, null, 2)}\n`,
});

/** Put uploaded parts on their own branch, so originals never enter main's history. */
export async function createUploadBranch(batch, files) {
  const tree = await post('/git/trees', { tree: files.map(({ path, sha }) => blobEntry(path, sha)) });
  const commit = await post('/git/commits', { message: `upload ${batch}`, tree: tree.sha, parents: [] });
  await post('/git/refs', { ref: `refs/heads/upload/${batch}`, sha: commit.sha });
}

export async function deleteUploadBranch(batch) {
  try {
    await githubApi(repoPath(`/git/refs/heads/upload/${batch}`), { method: 'DELETE' });
  } catch (error) {
    if (error.status !== 404 && error.status !== 422) throw error; // already gone
  }
}

/**
 * Change main in one commit. `build` gets the current library and queued job file
 * names, may edit the library in place, and returns extra tree entries. It runs again on
 * the newest state whenever the conversion worker or another tab pushed first.
 */
export async function commitChange(message, build) {
  for (let attempt = 1; ; attempt += 1) {
    const parent = await readHead();
    const root = await readTree(parent);
    const find = (path) => root.find((entry) => entry.path === path)?.sha;
    const library = await readJsonBlob(find('library.json'));
    const before = JSON.stringify(library);
    const inbox = find('inbox') ? (await readTree(find('inbox'))).map((entry) => entry.path) : [];
    const entries = build({ library, inbox });
    if (JSON.stringify(library) !== before) entries.push(jsonEntry('library.json', library));
    if (entries.length === 0) return;
    const tree = await post('/git/trees', { base_tree: parent, tree: entries });
    const commit = await post('/git/commits', { message, tree: tree.sha, parents: [parent] });
    try {
      await post('/git/refs/heads/main', { sha: commit.sha, force: false }, 'PATCH');
      return;
    } catch (error) {
      const conflict = error.status === 409 || (error.status === 422 && /fast.?forward/i.test(error.message));
      if (!conflict || attempt >= MAX_COMMIT_ATTEMPTS) throw error;
      await sleep(300 * attempt);
    }
  }
}
