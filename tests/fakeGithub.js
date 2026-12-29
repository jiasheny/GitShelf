/** In-memory GitHub Git API for one repository, covering the calls the page makes. */
export class FakeGithub {
  constructor(files = {}) {
    this.objects = new Map();
    this.refs = new Map();
    this.count = 0;
    this.requests = [];
    this.run = null;
    this.failBlob = () => false;
    this.beforePatch = null;
    this.commitFiles('main', files);
  }

  put(kind, value) {
    this.count += 1;
    const sha = `${kind}${this.count}`;
    this.objects.set(sha, value);
    return sha;
  }

  /** Commit straight to a branch, as the conversion worker would. null deletes a path. */
  commitFiles(branch, files) {
    const paths = { ...this.pathsOf(this.refs.get(branch)) };
    for (const [path, content] of Object.entries(files)) {
      if (content === null) delete paths[path];
      else {
        const bytes = ArrayBuffer.isView(content)
          ? content
          : new TextEncoder().encode(typeof content === 'string' ? content : JSON.stringify(content));
        paths[path] = this.put('blob', bytes);
      }
    }
    this.refs.set(branch, this.put('commit', { tree: this.put('tree', paths) }));
  }

  pathsOf(sha) {
    if (!sha) return {};
    const object = this.objects.get(sha);
    return sha.startsWith('commit') ? this.objects.get(object.tree) : object;
  }

  files(branch = 'main') { return Object.keys(this.pathsOf(this.refs.get(branch))).sort(); }

  bytes(path, branch = 'main') { return this.objects.get(this.pathsOf(this.refs.get(branch))[path]); }

  json(path) { return JSON.parse(new TextDecoder().decode(this.bytes(path))); }

  listTree(sha) {
    const [base, prefix = ''] = sha.split('@');
    const entries = new Map();
    for (const [path, blob] of Object.entries(this.pathsOf(base))) {
      if (!path.startsWith(prefix)) continue;
      const [head, ...rest] = path.slice(prefix.length).split('/');
      entries.set(head, rest.length
        ? { path: head, type: 'tree', sha: `${base}@${prefix}${head}/` }
        : { path: head, type: 'blob', sha: blob });
    }
    return [...entries.values()];
  }

  /** Returns [status, body], where body is JSON-able or raw bytes. */
  handle(method, url, body) {
    const { pathname } = new URL(url);
    const path = decodeURIComponent(pathname.replace(/^\/repos\/[^/]+\/[^/]+/, ''));
    this.requests.push(`${method} ${path}`);
    const last = path.split('/').at(-1);
    if (method === 'GET') {
      if (path === '') return [200, { permissions: { push: true } }];
      if (path === '/git/ref/heads/main') return [200, { object: { sha: this.refs.get('main') } }];
      if (path.startsWith('/git/trees/')) return [200, { tree: this.listTree(path.slice('/git/trees/'.length)) }];
      if (path.startsWith('/git/blobs/')) return [200, this.objects.get(last)];
      if (path.startsWith('/contents/')) {
        const bytes = this.bytes(path.slice('/contents/'.length));
        return bytes ? [200, bytes] : [404, { message: 'Not Found' }];
      }
      if (path.endsWith('/runs')) return [200, { workflow_runs: this.run ? [this.run] : [] }];
    }
    if (method === 'POST' && path === '/git/blobs') {
      if (this.failBlob(body)) return [400, { message: 'blob refused' }];
      return [201, { sha: this.put('blob', Uint8Array.from(atob(body.content), (c) => c.charCodeAt(0))) }];
    }
    if (method === 'POST' && path === '/git/trees') {
      const paths = { ...this.pathsOf(body.base_tree) };
      for (const entry of body.tree) {
        if (entry.sha === null) {
          if (!paths[entry.path]) return [422, { message: `missing ${entry.path}` }];
          delete paths[entry.path];
        } else paths[entry.path] = entry.sha || this.put('blob', new TextEncoder().encode(entry.content));
      }
      return [201, { sha: this.put('tree', paths) }];
    }
    if (method === 'POST' && path === '/git/commits') return [201, { sha: this.put('commit', body) }];
    if (method === 'POST' && path === '/git/refs') {
      this.refs.set(body.ref.replace('refs/heads/', ''), body.sha);
      return [201, {}];
    }
    if (method === 'PATCH' && path === '/git/refs/heads/main') {
      this.beforePatch?.();
      this.beforePatch = null;
      if (this.objects.get(body.sha).parents[0] !== this.refs.get('main')) {
        return [422, { message: 'Update is not a fast forward' }];
      }
      this.refs.set('main', body.sha);
      return [200, {}];
    }
    if (method === 'DELETE' && path.startsWith('/git/refs/heads/')) {
      return this.refs.delete(path.slice('/git/refs/heads/'.length)) ? [204, null] : [422, { message: 'gone' }];
    }
    throw new Error(`Unexpected GitHub call: ${method} ${path}`);
  }

  /** Replace fetch and XMLHttpRequest. `uploadMs` slows uploads down for a live demo. */
  install(target = globalThis, { uploadMs = 0 } = {}) {
    const github = this;
    const realFetch = target.fetch;
    target.fetch = async (url, options = {}) => {
      if (!String(url).startsWith('https://api.github.com')) return realFetch(url, options);
      const [status, body] = github.handle(options.method || 'GET', url, options.body && JSON.parse(options.body));
      const payload = body === null || ArrayBuffer.isView(body) ? body : JSON.stringify(body);
      return new Response(payload, { status });
    };
    target.XMLHttpRequest = class {
      upload = {};

      open(method, url) { Object.assign(this, { method, url }); }

      setRequestHeader() {}

      getResponseHeader() { return null; }

      async send(text) {
        for (let step = 1; step <= 4; step += 1) {
          await new Promise((resolve) => { setTimeout(resolve, uploadMs / 4); });
          this.upload.onprogress?.({ lengthComputable: true, loaded: step, total: 4 });
        }
        const [status, body] = github.handle(this.method, this.url, JSON.parse(text));
        Object.assign(this, { status, responseText: JSON.stringify(body) });
        this.onload();
      }
    };
  }
}

export function makeItem(id, extra = {}) {
  return {
    id, name: id, source: `${id}.pdf`, source_size: 1000, folder: '', pages: 10, ocr: false, images: 1,
    text: { path: `files/${id}/text.md`, size: 5 },
    bundle: { parts: [`files/${id}/bundle.001`], size: 50 },
    created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', ...extra,
  };
}
