// Tiny GitHub client for the "Add a part" page. Everything runs in the
// owner's browser with their own access key (a fine-grained token limited to
// this one repository); the key is never stored in the repo or sent anywhere
// but api.github.com.
const API = 'https://api.github.com';

/** Work out owner/repo: site.config.js wins, else the GitHub Pages address. */
export function detectRepo(configured) {
  if (configured && /^[\w.-]+\/[\w.-]+$/.test(configured)) {
    const [owner, name] = configured.split('/');
    return { owner, name };
  }
  const host = location.hostname.toLowerCase();
  const m = /^([a-z0-9-]+)\.github\.io$/.exec(host);
  if (!m) return null;
  const first = location.pathname.split('/').filter(Boolean)[0];
  // owner.github.io/<repo>/  or the special owner.github.io repo itself
  return { owner: m[1], name: first && !first.includes('.') ? decodeURIComponent(first) : host };
}

const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export class GitHubRepo {
  constructor({ owner, name }, token) {
    this.owner = owner;
    this.name = name;
    this.token = token;
    this.base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  }

  get label() {
    return `${this.owner}/${this.name}`;
  }

  async req(method, path, body) {
    const res = await fetch(API + path, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    if (!res.ok) {
      let msg = res.statusText;
      try { msg = (await res.json()).message || msg; } catch { /* not JSON */ }
      throw new ApiError(res.status, msg);
    }
    return res.status === 204 ? null : res.json();
  }

  /** Confirms the key works and can write. Returns the repo's default branch. */
  async check() {
    let info;
    try {
      info = await this.req('GET', this.base);
    } catch (err) {
      if (err.status === 401) throw new Error("GitHub didn't accept that key. Check you copied all of it, and that it hasn't expired.");
      if (err.status === 404 || err.status === 403) throw new Error(`That key can't see ${this.label}. When creating it, choose "Only select repositories" and pick ${this.name}.`);
      throw new Error(`Couldn't reach GitHub (${err.message}). Check your connection and try again.`);
    }
    if (!info.permissions?.push) {
      throw new Error('That key can read the repository but not change it. Edit the key on GitHub and set Contents to "Read and write".');
    }
    this.branch = info.default_branch;
    return info;
  }

  /** Files directly inside a folder ([] if the folder doesn't exist). */
  async listFolder(path) {
    try {
      const items = await this.req('GET', `${this.base}/contents/${encPath(path)}?ref=${encodeURIComponent(this.branch)}`);
      return Array.isArray(items) ? items.filter((i) => i.type === 'file') : [];
    } catch (err) {
      if (err.status === 404) return [];
      throw err;
    }
  }

  async readText(path) {
    try {
      const f = await this.req('GET', `${this.base}/contents/${encPath(path)}?ref=${encodeURIComponent(this.branch)}`);
      const bin = atob((f.content || '').replace(/\s/g, ''));
      return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    } catch (err) {
      if (err.status === 404) return null;
      throw err;
    }
  }

  /**
   * Saves files and deletions as ONE commit on the default branch.
   * put:    [{ path, file }]  (a File/Blob)  or  [{ path, text }]
   * remove: [path]            (must exist)
   * onProgress({ done, total, name }) is called as each file uploads.
   * Returns the new commit's sha.
   */
  async commit({ message, put = [], remove = [], onProgress = () => {} }) {
    const entries = [];
    let done = 0;
    for (const item of put) {
      onProgress({ done, total: put.length, name: item.path.split('/').pop() });
      const blob = item.text !== undefined
        ? await this.req('POST', `${this.base}/git/blobs`, { content: item.text, encoding: 'utf-8' })
        : await this.req('POST', `${this.base}/git/blobs`, { content: await toBase64(item.file), encoding: 'base64' });
      entries.push({ path: item.path, mode: '100644', type: 'blob', sha: blob.sha });
      done++;
    }
    for (const path of remove) entries.push({ path, mode: '100644', type: 'blob', sha: null });
    onProgress({ done, total: put.length, name: null });

    // If something else changed the branch meanwhile, rebuild on top and retry.
    for (let attempt = 0; ; attempt++) {
      const ref = await this.req('GET', `${this.base}/git/ref/heads/${encodeURIComponent(this.branch)}`);
      const parent = await this.req('GET', `${this.base}/git/commits/${ref.object.sha}`);
      const tree = await this.req('POST', `${this.base}/git/trees`, { base_tree: parent.tree.sha, tree: entries });
      const commit = await this.req('POST', `${this.base}/git/commits`, { message, tree: tree.sha, parents: [ref.object.sha] });
      try {
        await this.req('PATCH', `${this.base}/git/refs/heads/${encodeURIComponent(this.branch)}`, { sha: commit.sha, force: false });
        return commit.sha;
      } catch (err) {
        if (err.status === 422 && attempt < 3) continue;
        throw err;
      }
    }
  }

  /**
   * The publish run for a commit: { status, conclusion, html_url } or
   * null if the key isn't allowed to read Actions (then we can't tell).
   * Returns { status: 'waiting' } until GitHub has queued the run.
   */
  async runFor(sha) {
    try {
      const r = await this.req('GET', `${this.base}/actions/runs?head_sha=${sha}&per_page=5`);
      return r.workflow_runs?.[0] || { status: 'waiting' };
    } catch (err) {
      if (err.status === 403 || err.status === 404) return null;
      throw err;
    }
  }

  async latestRun() {
    const r = await this.req('GET', `${this.base}/actions/runs?branch=${encodeURIComponent(this.branch)}&per_page=1`);
    return r.workflow_runs?.[0] || null;
  }
}

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(new Error(`Couldn't read ${blob.name || 'a file'} from your computer.`));
    reader.readAsDataURL(blob);
  });
}

// ---------- the saved key ----------
const KEY = 'parts-library-github-key';
export const savedToken = {
  get() {
    try { return localStorage.getItem(KEY) || sessionStorage.getItem(KEY) || ''; } catch { return ''; }
  },
  set(token, remember) {
    try {
      this.clear();
      (remember ? localStorage : sessionStorage).setItem(KEY, token);
    } catch { /* private mode: stays in memory for this page only */ }
  },
  clear() {
    try { localStorage.removeItem(KEY); sessionStorage.removeItem(KEY); } catch { /* ignore */ }
  },
};
