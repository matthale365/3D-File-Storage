// "Add a part" page + owner tools on part pages. Saves straight to the
// GitHub repo with the owner's access key; the publish workflow then
// rebuilds the site.
import { GitHubRepo, detectRepo, savedToken } from './github.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MB = 1024 * 1024;
const HARD_LIMIT = 100 * MB; // GitHub refuses bigger files
const SOFT_LIMIT = 50 * MB;
const IMAGE = /\.(png|jpe?g|webp)$/i;
const PREVIEWABLE = /\.(step|stp|3mf|stl|iges|igs)$/i;

function bytes(n) {
  if (n < 1024 ** 2) return Math.max(1, Math.round(n / 1024)) + ' KB';
  return (n / 1024 ** 2).toFixed(1) + ' MB';
}
/** Same rule the build script uses to turn a folder name into a part link. */
const partId = (folder) => folder.trim().replace(/\s+/g, '-');
function cleanName(s) {
  return s.replace(/[\\/:*?"<>|#%\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
}
/** The folder a part lives in (null for a loose file in models/). */
function folderOf(model) {
  const parts = model.files[0]?.path.split('/') || [];
  return parts.length === 3 ? parts[1] : null;
}

export function initManage({ site, getLibrary, forgetLibrary }) {
  const target = detectRepo(site.repo);
  let repo = null; // a checked GitHubRepo once connected
  let connecting = null;

  async function connect(token) {
    const r = new GitHubRepo(target, token);
    await r.check();
    repo = r;
    return r;
  }
  /** Reconnect quietly with a saved key; resolves to the repo or null. */
  function ensureConnected() {
    if (repo) return Promise.resolve(repo);
    const token = savedToken.get();
    if (!token || !target) return Promise.resolve(null);
    connecting ??= connect(token).catch(() => null).finally(() => { connecting = null; });
    return connecting;
  }

  // ---------- connect panel ----------
  function renderConnect() {
    $('connect').hidden = false;
    $('upload-form').hidden = true;
    $('manage-foot').hidden = true;
    if (!target) {
      $('connect').innerHTML = `<p class="notice">Uploading works on your published site (the github.io address). To use it elsewhere, set <code>repo</code> in <code>site.config.js</code>.</p>`;
      return;
    }
    const params = new URLSearchParams({
      name: `${site.title} uploads`,
      description: `Lets the ${site.title} page add parts to ${target.owner}/${target.name}`,
      target_name: target.owner,
      expires_in: 'none',
      contents: 'write',
      actions: 'read',
    });
    $('token-link').href = `https://github.com/settings/personal-access-tokens/new?${params}`;
    $('repo-name-1').textContent = target.name;
  }

  $('token-connect').addEventListener('click', async () => {
    const token = $('token-input').value.trim();
    const err = $('connect-error');
    err.textContent = '';
    if (!token) { err.textContent = 'Paste the key from GitHub first.'; return; }
    const btn = $('token-connect');
    btn.disabled = true;
    btn.textContent = 'Checking…';
    try {
      await connect(token);
      savedToken.set(token, $('token-remember').checked);
      $('token-input').value = '';
      renderForm(currentPrefill);
      updateChrome();
    } catch (e) {
      err.textContent = e.message;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Connect';
    }
  });
  $('token-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('token-connect').click(); });

  $('disconnect').addEventListener('click', () => {
    savedToken.clear();
    repo = null;
    updateChrome();
    renderConnect();
  });

  // ---------- upload form ----------
  let picked = []; // [{ file, name, thumb:boolean }]
  let existing = null; // { model, folder, files:[{name, path, remove}] } when adding to a part
  let currentPrefill = null;

  async function renderForm(prefillId) {
    $('connect').hidden = true;
    $('upload-form').hidden = false;
    $('manage-foot').hidden = false;
    $('repo-label').textContent = repo.label;
    picked = [];
    existing = null;
    $('publish-status').innerHTML = '';
    $('part-name').value = '';
    $('part-desc-input').value = '';
    $('part-tags-input').value = '';
    let lib = { models: [] };
    try { lib = await getLibrary(); } catch { /* list not built yet */ }
    $('part-names').innerHTML = lib.models.map(folderOf).filter(Boolean).map((f) => `<option value="${esc(f)}"></option>`).join('');
    const model = prefillId && lib.models.find((m) => m.id === prefillId);
    if (model && folderOf(model)) $('part-name').value = folderOf(model);
    await nameChanged();
    renderFiles();
    $('part-name').focus();
  }

  async function nameChanged() {
    const name = cleanName($('part-name').value);
    let lib = { models: [] };
    try { lib = await getLibrary(); } catch { /* ignore */ }
    const model = lib.models.find((m) => folderOf(m)?.toLowerCase() === name.toLowerCase());
    if (model && existing?.model !== model) {
      existing = { model, folder: folderOf(model), files: model.files.map((f) => ({ name: f.name, path: f.path, remove: false })) };
      if (!$('part-desc-input').value) $('part-desc-input').value = model.description || '';
      if (!$('part-tags-input').value) $('part-tags-input').value = (model.tags || []).join(', ');
    } else if (!model) {
      existing = null;
    }
    $('manage-title').textContent = existing ? `Update ${existing.model.title}` : 'Add a part';
    $('name-note').textContent = existing
      ? 'This part already exists. New files are added to it; a file with the same name replaces the old one.'
      : name ? `New part. It will appear as “${name}”.` : '';
    $('publish').textContent = existing ? 'Publish changes' : 'Publish part';
    renderFiles();
  }
  $('part-name').addEventListener('input', () => nameChanged());

  function addFiles(files, folderName) {
    for (const file of files) {
      if (file.name.startsWith('.') || file.name === 'Thumbs.db') continue;
      const name = cleanName(file.name);
      picked = picked.filter((p) => p.name !== name);
      picked.push({ file, name, thumb: false });
    }
    // The first picture becomes the gallery picture.
    if (!picked.some((p) => p.thumb)) {
      const img = picked.find((p) => IMAGE.test(p.name));
      if (img) img.thumb = true;
    }
    if (folderName && !cleanName($('part-name').value)) {
      $('part-name').value = cleanName(folderName);
      nameChanged();
    }
    renderFiles();
  }

  function problems() {
    const out = [];
    if (!cleanName($('part-name').value)) out.push('Give the part a name.');
    const removing = existing?.files.filter((f) => f.remove).length || 0;
    if (!picked.length && !removing && !existing) out.push('Add at least one file.');
    for (const p of picked) if (p.file.size > HARD_LIMIT) out.push(`${p.name} is ${bytes(p.file.size)}. GitHub only accepts files up to 100 MB.`);
    const keeping = (existing?.files.filter((f) => !f.remove).length || 0) + picked.length;
    if (existing && keeping === 0) out.push('That would leave the part empty. Use “Remove part” on its page instead.');
    return out;
  }

  function renderFiles() {
    const rows = [];
    for (const [i, p] of picked.entries()) {
      const big = p.file.size > HARD_LIMIT ? 'is-error' : p.file.size > SOFT_LIMIT ? 'is-warn' : '';
      const replaces = existing?.files.some((f) => f.name === p.name && !f.remove);
      const note = p.thumb ? 'Gallery picture'
        : replaces ? 'Replaces the old file'
        : PREVIEWABLE.test(p.name) ? '' : IMAGE.test(p.name) ? 'Picture' : 'Download only';
      rows.push(`<li class="file-row is-new ${big}">
        <span class="fr-name">${esc(p.name)}</span>
        <span class="fr-meta">${esc(note)}${note ? ' ' : ''}<span>${bytes(p.file.size)}</span></span>
        <button type="button" class="link-btn" data-unpick="${i}" aria-label="Don't upload ${esc(p.name)}">Remove</button>
      </li>`);
    }
    for (const [i, f] of (existing?.files || []).entries()) {
      if (picked.some((p) => p.name === f.name)) continue; // shown as being replaced
      rows.push(`<li class="file-row is-existing ${f.remove ? 'is-removed' : ''}">
        <span class="fr-name">${esc(f.name)}</span>
        <span class="fr-meta">${f.remove ? 'Will be deleted' : 'Already in this part'}</span>
        <button type="button" class="link-btn" data-toggle-existing="${i}">${f.remove ? 'Keep' : 'Delete'}</button>
      </li>`);
    }
    $('file-list').innerHTML = rows.join('');
    $('file-list').hidden = !rows.length;
    const big = picked.filter((p) => p.file.size > SOFT_LIMIT && p.file.size <= HARD_LIMIT);
    $('size-note').textContent = big.length ? 'Files over 50 MB work, but they make the page slow to preview on phones.' : '';
  }

  $('file-list').addEventListener('click', (e) => {
    const un = e.target.closest('[data-unpick]')?.dataset.unpick;
    if (un !== undefined) {
      const [gone] = picked.splice(Number(un), 1);
      if (gone?.thumb) { const img = picked.find((p) => IMAGE.test(p.name)); if (img) img.thumb = true; }
      renderFiles();
      return;
    }
    const t = e.target.closest('[data-toggle-existing]')?.dataset.toggleExisting;
    if (t !== undefined && existing) {
      existing.files[Number(t)].remove = !existing.files[Number(t)].remove;
      renderFiles();
    }
  });

  // drop zone: files or whole folders
  const zone = $('dropzone');
  $('pick-files').addEventListener('click', () => $('file-input').click());
  $('file-input').addEventListener('change', (e) => { addFiles([...e.target.files]); e.target.value = ''; });
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('is-over'); });
  zone.addEventListener('dragleave', (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('is-over'); });
  zone.addEventListener('drop', async (e) => {
    e.preventDefault();
    zone.classList.remove('is-over');
    const entries = [...(e.dataTransfer.items || [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
    if (!entries.length) { addFiles([...e.dataTransfer.files]); return; }
    const files = [];
    let folderName = null;
    for (const entry of entries) {
      if (entry.isDirectory) { folderName ??= entry.name; files.push(...await readFolder(entry)); }
      else files.push(await new Promise((res, rej) => entry.file(res, rej)));
    }
    addFiles(files, folderName);
  });
  // Dropping anywhere else on the page shouldn't open the file in the browser.
  window.addEventListener('dragover', (e) => { if (!$('manage').hidden) e.preventDefault(); });
  window.addEventListener('drop', (e) => { if (!$('manage').hidden && !zone.contains(e.target)) e.preventDefault(); });

  $('upload-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const out = $('publish-status');
    const issues = problems();
    if (issues.length) { out.innerHTML = `<span class="error">${issues.map(esc).join(' ')}</span>`; return; }

    const name = cleanName($('part-name').value);
    const folder = existing?.folder || name;
    const base = `models/${folder}/`;
    const put = picked.map((p) => ({
      path: base + (p.thumb ? 'thumbnail.' + p.name.split('.').pop().toLowerCase() : p.name),
      file: p.file,
    }));

    // info.json: title, description, tags (keeping anything else already in it)
    const btn = $('publish');
    btn.disabled = true;
    const meter = (pct) => `<span class="meter"><span style="width:${Math.round(pct * 100)}%"></span></span>`;
    try {
      out.textContent = 'Preparing…';
      let info = {};
      const oldInfo = existing ? await repo.readText(base + 'info.json') : null;
      if (oldInfo) { try { info = JSON.parse(oldInfo); } catch { info = {}; } }
      const tags = $('part-tags-input').value.split(',').map((t) => t.trim()).filter(Boolean);
      const desc = $('part-desc-input').value.trim();
      info.title = info.title || name;
      if (desc) info.description = desc; else delete info.description;
      if (tags.length) info.tags = tags; else delete info.tags;
      put.push({ path: base + 'info.json', text: JSON.stringify(info, null, 2) + '\n' });

      // Deletions: files marked "Delete", plus an old thumbnail being replaced.
      const remove = [];
      const inFolder = existing ? await repo.listFolder(`models/${folder}`) : [];
      const putPaths = new Set(put.map((p) => p.path));
      for (const f of existing?.files || []) if (f.remove && !picked.some((p) => p.name === f.name)) remove.push(f.path);
      if (picked.some((p) => p.thumb)) {
        for (const f of inFolder) if (/^thumbnail\.(png|jpe?g|webp)$/i.test(f.name) && !putPaths.has(f.path)) remove.push(f.path);
      }
      const removable = new Set(inFolder.map((f) => f.path));

      const sha = await repo.commit({
        message: existing ? `Update ${folder}` : `Add ${folder}`,
        put,
        remove: remove.filter((p) => removable.has(p)),
        onProgress: ({ done, total, name: fname }) => {
          const total2 = put.length;
          out.innerHTML = fname
            ? `Uploading ${esc(fname)} (${done + 1} of ${total2})${meter(done / total2)}`
            : `Saving to GitHub…${meter(1)}`;
        },
      });
      picked = [];
      forgetLibrary();
      watchBuild(sha, out, `#/part/${encodeURIComponent(partId(folder))}`, 'View the part');
      existing = null;
      renderFiles();
    } catch (err) {
      out.innerHTML = `<span class="error">Upload failed: ${esc(err.message)}. Nothing was changed; try again.</span>`;
    } finally {
      btn.disabled = false;
    }
  });

  // ---------- follow the rebuild ----------
  async function watchBuild(sha, out, liveHref, liveLabel) {
    const started = Date.now();
    const say = (html) => { out.innerHTML = html; };
    say('Saved to GitHub. Building the site, usually 1 to 3 minutes. You can leave this page.');
    let watching = sha;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    while (Date.now() - started < 15 * 60 * 1000) {
      await sleep(6000);
      let run;
      try { run = watching === 'latest' ? await repo.latestRun() : await repo.runFor(watching); } catch { continue; }
      if (run === null) return waitForList(started, out, liveHref, liveLabel); // key can't read Actions
      if (run.status !== 'completed') continue;
      if (run.conclusion === 'success') {
        // Pages takes a moment to start serving the new version.
        await sleep(20000);
        forgetLibrary();
        say(`Live on the site. <a href="${liveHref}">${esc(liveLabel)}</a>`);
        return;
      }
      if (run.conclusion === 'cancelled') { watching = 'latest'; continue; } // a newer upload took over
      say(`<span class="error">Saved, but the site build failed.</span> <a href="${esc(run.html_url)}" target="_blank" rel="noopener">See what went wrong on GitHub</a>`);
      return;
    }
    say('Saved to GitHub. The build is taking longer than usual; check the Actions tab on GitHub.');
  }

  // Without Actions access: watch models.json until it changes.
  async function waitForList(started, out, liveHref, liveLabel) {
    let before = null;
    try { before = (await (await fetch('models.json', { cache: 'no-store' })).json()).generated; } catch { /* ignore */ }
    while (Date.now() - started < 10 * 60 * 1000) {
      await new Promise((r) => setTimeout(r, 10000));
      try {
        const now = (await (await fetch('models.json', { cache: 'no-store' })).json()).generated;
        if (now && now !== before) { forgetLibrary(); out.innerHTML = `Live on the site. <a href="${liveHref}">${esc(liveLabel)}</a>`; return; }
      } catch { /* keep waiting */ }
    }
    out.textContent = 'Saved to GitHub. If the part hasn’t appeared in a few minutes, check the Actions tab on GitHub.';
  }

  // ---------- owner tools on a part page ----------
  async function showPartTools(model) {
    const box = $('owner-tools');
    box.hidden = true;
    $('owner-status').innerHTML = '';
    const r = await ensureConnected();
    if (!r || !folderOf(model)) return;
    box.hidden = false;
    $('edit-part').href = `#/add/${encodeURIComponent(model.id)}`;
    $('remove-part').onclick = async () => {
      const folder = folderOf(model);
      if (!confirm(`Remove “${model.title}” and all its files from the library? You can get it back from the repository's history on GitHub.`)) return;
      const out = $('owner-status');
      $('remove-part').disabled = true;
      try {
        out.textContent = 'Removing…';
        const files = await repo.listFolder(`models/${folder}`);
        const sha = await repo.commit({ message: `Remove ${folder}`, remove: files.map((f) => f.path) });
        forgetLibrary();
        watchBuild(sha, out, '#/', 'Back to all parts');
      } catch (err) {
        out.innerHTML = `<span class="error">Couldn't remove it: ${esc(err.message)}</span>`;
      } finally {
        $('remove-part').disabled = false;
      }
    };
  }

  function updateChrome() { /* the masthead button is always shown (see site.config.js) */ }

  return {
    async showAdd(prefillId) {
      currentPrefill = prefillId || null;
      const r = await ensureConnected();
      if (r) renderForm(currentPrefill); else renderConnect();
      updateChrome();
    },
    showPartTools,
    async init() {
      await ensureConnected();
      updateChrome();
    },
  };
}

function readFolder(dirEntry) {
  return new Promise((resolve) => {
    const reader = dirEntry.createReader();
    const all = [];
    const next = () => reader.readEntries(async (batch) => {
      if (!batch.length) {
        const files = [];
        for (const entry of all) {
          if (entry.isFile) files.push(await new Promise((res) => entry.file(res, () => res(null))));
          else files.push(...await readFolder(entry)); // nested folders are flattened
        }
        resolve(files.filter(Boolean));
        return;
      }
      all.push(...batch);
      next();
    }, () => resolve([]));
    next();
  });
}
