// Cockatoo: the teacher posts snippets, students read and copy them.
// Storage: posts.json in the GitHub repo (written with the teacher's token through the GitHub API).
// Delivery: readers poll posts.json on GitHub Pages; ntfy.sh pushes new posts instantly meanwhile.
(() => {
  const C = window.COCKATOO;
  const $ = (s) => document.querySelector(s);

  const TYPES = [
    ['prompt', 'PROMPT'],
    ['code', 'CODE'],
    ['data', 'DATA'],
    ['result', 'RESULT'],
    ['note', 'NOTE'],
  ];
  const LABEL = Object.fromEntries(TYPES);
  const LS = { token: 'cockatoo.token', size: 'cockatoo.size', seen: 'cockatoo.seen', hide: 'cockatoo.hide' };
  const API = `https://api.github.com/repos/${C.owner}/${C.repo}`;
  const PENDING_TTL = 6 * 60 * 1000; // a pushed post must reach posts.json within this time
  const FAST_POLL = 4000;
  const BOARD_TAG = '[board] '; // marks commits made from the page, so a wipe can tell them from code commits
  // Board commits made before BOARD_TAG existed
  const LEGACY_BOARD = /^((PROMPT|CODE|DATA|RESULT|NOTE): |Delete (PROMPT|CODE|DATA|RESULT|NOTE)$|Clear board$)/;

  let published = [];
  const pending = new Map(); // id -> { post, at }: pushed by ntfy, not yet in posts.json
  const seen = new Set(JSON.parse(localStorage.getItem(LS.seen) || '[]'));
  let firstVisit = !localStorage.getItem(LS.seen);
  const hidden = new Set(JSON.parse(localStorage.getItem(LS.hide) || '[]'));
  let currentType = 'prompt';
  let unread = 0;
  let fastUntil = 0;
  let pollTimer = null;
  let inFlight = false;

  const token = () => localStorage.getItem(LS.token);
  const isTeacher = () => !!token();

  // ---------- Pixel cockatoo ----------
  const BIRD = [
    '..Y.Y.......',
    '...YYY......',
    '....YYY.....',
    '....WWWW....',
    '...WWWKWG...',
    '...WWWWGG...',
    '..WWWWWW....',
    '..WWWWWW....',
    '.WWWWWW.....',
    '.WWWWW......',
    '..WW........',
    '..K.K.......',
  ];
  function birdSvg() {
    const fill = { Y: '#ffd36e', W: '#f7f3ff', K: '#0d0221', G: '#8a8a9e' };
    let rects = '';
    BIRD.forEach((row, y) => [...row].forEach((ch, x) => {
      if (fill[ch]) rects += `<rect x="${x}" y="${y}" width="1" height="1" fill="${fill[ch]}"/>`;
    }));
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" shape-rendering="crispEdges">${rects}</svg>`;
  }

  // ---------- Helpers ----------
  function b64encode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function b64decode(b64) {
    return new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0)));
  }
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  function validPost(p) {
    return p && typeof p.id === 'string' && typeof p.body === 'string' && typeof p.at === 'string' && LABEL[p.type];
  }
  function button(text, onClick, cls = 'btn', title = '') {
    const b = document.createElement('button');
    b.className = cls;
    b.textContent = text;
    if (title) b.title = title;
    b.addEventListener('click', onClick);
    return b;
  }
  function setStatus(kind, text) {
    const el = $('#status');
    el.className = `status ${kind}`;
    el.textContent = `● ${text}${isTeacher() ? ' · TEACHER' : ''}`;
  }
  function updateTitle() {
    document.title = unread ? `(${unread}) Cockatoo` : 'Cockatoo';
  }

  // ---------- Rendering ----------
  function visiblePosts() {
    const byId = new Map(published.map((p) => [p.id, p]));
    for (const { post } of pending.values()) if (!byId.has(post.id)) byId.set(post.id, post);
    return [...byId.values()].sort((a, b) => b.at.localeCompare(a.at));
  }

  function card(p, isNew) {
    const el = document.createElement('article');
    el.className = `card t-${p.type}${isNew ? ' new' : ''}`;
    if (isNew) setTimeout(() => el.classList.remove('new'), 2 * 60 * 1000);
    el.dataset.key = `${p.id}|${p.at}`;

    const head = document.createElement('div');
    head.className = 'card-head';
    const badge = Object.assign(document.createElement('span'), { className: 'badge', textContent: LABEL[p.type] });
    const fresh = Object.assign(document.createElement('span'), { className: 'badge-new', textContent: 'NEW' });
    const title = Object.assign(document.createElement('span'), { className: 'card-title', textContent: p.title || '' });
    const meta = Object.assign(document.createElement('span'), {
      className: 'meta',
      textContent: [p.type === 'code' && p.lang ? p.lang : '', clock(p.at)].filter(Boolean).join(' · '),
    });
    const actions = Object.assign(document.createElement('span'), { className: 'card-actions' });
    actions.append(button('COPY', (e) => copy(p.body, e.currentTarget), 'btn', 'Copy to clipboard'));
    if (isTeacher()) actions.append(deleteButton(p));
    head.append(badge, fresh, title, meta, actions);

    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = p.body;
    if (p.type === 'code' && window.hljs) {
      try {
        code.innerHTML = p.lang && hljs.getLanguage(p.lang)
          ? hljs.highlight(p.body, { language: p.lang }).value
          : hljs.highlightAuto(p.body).value;
      } catch { code.textContent = p.body; }
    }
    pre.append(code);
    el.append(head, pre);
    return el;
  }

  // Updates the feed in place, so a student selecting text in an older card keeps the selection.
  function render() {
    const feed = $('#feed');
    const list = visiblePosts();
    const shown = list.filter((p) => !hidden.has(p.type));
    const existing = new Map([...feed.children].map((n) => [n.dataset.key, n]));
    const wanted = new Set(shown.map((p) => `${p.id}|${p.at}`));
    for (const [key, node] of existing) if (!wanted.has(key)) node.remove();

    let fresh = 0;
    shown.forEach((p, i) => {
      const key = `${p.id}|${p.at}`;
      const node = existing.get(key) || card(p, !firstVisit && !seen.has(p.id));
      if (feed.children[i] !== node) feed.insertBefore(node, feed.children[i] || null);
    });
    for (const p of list) {
      if (!seen.has(p.id)) {
        seen.add(p.id);
        if (!firstVisit) fresh++;
      }
    }
    localStorage.setItem(LS.seen, JSON.stringify([...seen].slice(-500)));
    $('#empty').hidden = list.length > 0;
    if (fresh && document.hidden) {
      unread += fresh;
      updateTitle();
    }
  }

  function rebuild() {
    $('#feed').replaceChildren();
    render();
  }

  async function copy(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = Object.assign(document.createElement('textarea'), { value: text });
      document.body.append(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    const old = btn.textContent;
    btn.textContent = 'COPIED ✓';
    btn.classList.add('copied');
    setTimeout(() => { btn.textContent = old; btn.classList.remove('copied'); }, 1500);
  }

  // ---------- Reading ----------
  async function fetchPublished() {
    if (isTeacher()) return (await apiGet()).doc;
    const r = await fetch(`${C.path}?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }

  function setPublished(posts) {
    published = (posts || []).filter(validPost);
    const ids = new Set(published.map((p) => p.id));
    const now = Date.now();
    for (const [id, { at }] of pending) if (ids.has(id) || now - at > PENDING_TTL) pending.delete(id);
    render();
    firstVisit = false; // posts already there on a first visit are not flagged NEW
  }

  function interval() {
    if (Date.now() < fastUntil) return FAST_POLL;
    return C.pollSeconds * 1000 * (document.hidden ? 2 : 1);
  }

  async function poll() {
    clearTimeout(pollTimer);
    if (inFlight) return; // the running poll schedules the next one
    inFlight = true;
    try {
      const doc = await fetchPublished();
      setPublished(doc.posts);
      setStatus('ok', 'LIVE');
    } catch {
      setStatus('bad', 'OFFLINE · RETRYING');
    } finally {
      inFlight = false;
    }
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, interval());
  }

  // Instant channel. Anyone can publish to an ntfy topic, so pushed posts are only provisional:
  // one that never shows up in posts.json disappears after PENDING_TTL.
  function listen() {
    if (!C.ntfyTopic || !window.EventSource) return;
    const es = new EventSource(`https://ntfy.sh/${encodeURIComponent(C.ntfyTopic)}/sse`);
    es.onmessage = (e) => {
      let m;
      try {
        const evt = JSON.parse(e.data);
        if (evt.event !== 'message') return;
        m = JSON.parse(evt.message);
      } catch { return; }
      fastUntil = Date.now() + 3 * 60 * 1000;
      if (m.k === 'post' && validPost(m.post)) {
        pending.set(m.post.id, { post: m.post, at: Date.now() });
        render();
      } else if (m.k === 'delete') {
        pending.delete(m.id);
      } else if (m.k === 'clear') {
        pending.clear();
      }
      poll();
    };
  }

  function notify(obj) {
    if (!C.ntfyTopic) return;
    let message = JSON.stringify(obj);
    if (new TextEncoder().encode(message).length > 3800) message = JSON.stringify({ k: 'ping' }); // ntfy limit is 4 KB
    fetch('https://ntfy.sh/', { method: 'POST', body: JSON.stringify({ topic: C.ntfyTopic, message }) }).catch(() => {});
  }

  // ---------- Writing (teacher) ----------
  const authHeaders = () => ({
    Authorization: `Bearer ${token()}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  });

  async function apiGet() {
    const r = await fetch(`${API}/contents/${C.path}?ref=${C.branch}`, { headers: authHeaders(), cache: 'no-store' });
    if (r.status === 404) return { doc: { posts: [] }, sha: null };
    if (r.status === 401) { logout(); throw new Error('Token rejected, log in again'); }
    if (!r.ok) throw new Error(`GitHub ${r.status}`);
    const j = await r.json();
    return { doc: JSON.parse(b64decode(j.content)), sha: j.sha };
  }

  async function mutate(change, message) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const { doc, sha } = await apiGet();
      doc.posts = (doc.posts || []).filter(validPost);
      change(doc);
      doc.updated = new Date().toISOString();
      const body = { message: `${BOARD_TAG}${message}`, branch: C.branch, content: b64encode(JSON.stringify(doc, null, 2) + '\n') };
      if (sha) body.sha = sha;
      const r = await fetch(`${API}/contents/${C.path}`, {
        method: 'PUT',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (r.ok) { setPublished(doc.posts); return; }
      if (r.status === 409 || r.status === 422) continue; // file changed meanwhile: reload and retry
      const err = await r.json().catch(() => ({}));
      throw new Error(`GitHub ${r.status}${err.message ? `: ${err.message}` : ''}`);
    }
    throw new Error('GitHub kept refusing the change, try again');
  }

  function say(text, kind = '') {
    const el = $('#send-msg');
    el.textContent = text;
    el.className = `send-msg ${kind}`;
  }

  async function send() {
    const area = $('#post-body');
    const text = area.value.replace(/\s+$/, '');
    if (!text.trim()) { area.focus(); return; }
    const post = {
      id: newId(),
      type: currentType,
      title: $('#post-title').value.trim(),
      lang: currentType === 'code' ? $('#post-lang').value : '',
      body: text,
      at: new Date().toISOString(),
    };
    const btn = $('#send');
    btn.disabled = true;
    say('TRANSMITTING…');
    try {
      const summary = post.title || text.split('\n')[0].slice(0, 50);
      await mutate((d) => d.posts.push(post), `${LABEL[post.type]}: ${summary}`);
      notify({ k: 'post', post });
      area.value = '';
      $('#post-title').value = '';
      say('SENT ✓', 'ok');
      setTimeout(() => say(''), 2500);
    } catch (e) {
      say(e.message, 'bad');
    } finally {
      btn.disabled = false;
      area.focus();
    }
  }

  // Two clicks to confirm, without a browser dialog.
  function armed(btn, label, action) {
    if (btn.classList.contains('armed')) {
      btn.classList.remove('armed');
      action();
      return;
    }
    const old = btn.textContent;
    btn.classList.add('armed');
    btn.textContent = label;
    setTimeout(() => { btn.classList.remove('armed'); btn.textContent = old; }, 3000);
  }

  function deleteButton(p) {
    return button('✕', (e) => armed(e.currentTarget, 'SURE?', async () => {
      try {
        await mutate((d) => { d.posts = d.posts.filter((x) => x.id !== p.id); }, `Delete ${LABEL[p.type]}`);
        pending.delete(p.id);
        notify({ k: 'delete', id: p.id });
        render();
      } catch (err) { say(err.message, 'bad'); }
    }), 'btn', 'Delete');
  }

  async function clearBoard(e) {
    armed(e.currentTarget, 'REALLY CLEAR?', async () => {
      try {
        await mutate((d) => { d.posts = []; }, 'Clear board');
        pending.clear();
        notify({ k: 'clear' });
        say('BOARD CLEARED (still in git history)', 'ok');
      } catch (err) { say(err.message, 'bad'); }
    });
  }

  // Rewrites the branch so no commit ever contained a post: every board commit is dropped and every
  // code commit is recreated (same message, author and date) with an empty posts.json.
  async function wipeHistory() {
    const gh = async (path, opts = {}) => {
      const r = await fetch(`${API}${path}`, {
        ...opts,
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        cache: 'no-store',
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(`GitHub ${r.status}${err.message ? `: ${err.message}` : ''}`);
      }
      return r.json();
    };
    const post = (path, body) => gh(path, { method: 'POST', body: JSON.stringify(body) });

    say('READING HISTORY…');
    const head = (await gh(`/git/ref/heads/${C.branch}`)).object.sha;
    const commits = [];
    for (let page = 1; ; page++) {
      const batch = await gh(`/commits?sha=${head}&per_page=100&page=${page}`);
      commits.push(...batch);
      if (batch.length < 100) break;
    }
    if (commits.some((c) => c.parents.length > 1)) throw new Error('History has merge commits; wipe it from git instead');
    const isBoard = (m) => m.startsWith(BOARD_TAG) || LEGACY_BOARD.test(m);
    const keep = commits.reverse().filter((c) => !isBoard(c.commit.message));
    if (!keep.length) throw new Error('No code commit found, nothing to rebuild on');

    const empty = await post('/git/blobs', {
      content: JSON.stringify({ updated: new Date().toISOString(), posts: [] }, null, 2) + '\n',
      encoding: 'utf-8',
    });
    let parent = null;
    for (const [i, c] of keep.entries()) {
      say(`REWRITING ${i + 1}/${keep.length}…`);
      const tree = await post('/git/trees', {
        base_tree: c.commit.tree.sha,
        tree: [{ path: C.path, mode: '100644', type: 'blob', sha: empty.sha }],
      });
      const { author, committer, message } = c.commit;
      const commit = await post('/git/commits', {
        message, author, committer, tree: tree.sha, parents: parent ? [parent] : [],
      });
      parent = commit.sha;
    }
    await gh(`/git/refs/heads/${C.branch}`, { method: 'PATCH', body: JSON.stringify({ sha: parent, force: true }) });
    return commits.length - keep.length;
  }

  async function onWipe(e) {
    armed(e.currentTarget, 'ERASE FOREVER?', async () => {
      const btn = $('#wipe-history');
      btn.disabled = true;
      try {
        const removed = await wipeHistory();
        pending.clear();
        notify({ k: 'clear' });
        setPublished([]);
        say(`HISTORY WIPED: ${removed} board commit${removed === 1 ? '' : 's'} erased`, 'ok');
      } catch (err) {
        say(err.message, 'bad');
      } finally {
        btn.disabled = false;
      }
    });
  }

  // ---------- Teacher login ----------
  function applyRole() {
    $('#composer').hidden = !isTeacher();
    $('#teacher-btn').textContent = isTeacher() ? 'log out' : 'teacher';
    rebuild();
    poll();
  }

  function logout() {
    localStorage.removeItem(LS.token);
    applyRole();
  }

  function openLogin() {
    $('#login-msg').textContent = '';
    $('#token').value = '';
    $('#login').showModal();
  }

  async function onLogin(e) {
    if (e.submitter && e.submitter.value === 'cancel') return;
    e.preventDefault();
    const t = $('#token').value.trim();
    const msg = $('#login-msg');
    if (!t) return;
    msg.className = 'send-msg';
    msg.textContent = 'CHECKING…';
    try {
      const r = await fetch(API, { headers: { Authorization: `Bearer ${t}`, Accept: 'application/vnd.github+json' } });
      if (!r.ok) throw new Error(r.status === 401 ? 'Token rejected' : `GitHub ${r.status}: cannot see ${C.owner}/${C.repo}`);
      localStorage.setItem(LS.token, t);
      $('#login').close();
      applyRole();
      $('#post-body').focus();
    } catch (err) {
      msg.className = 'send-msg bad';
      msg.textContent = err.message;
    }
  }

  // ---------- Controls ----------
  function setupControls() {
    const filters = $('#filters');
    const picker = $('#type-picker');
    for (const [type, label] of TYPES) {
      const chip = button(label, () => {
        if (hidden.has(type)) hidden.delete(type); else hidden.add(type);
        chip.setAttribute('aria-pressed', String(!hidden.has(type)));
        localStorage.setItem(LS.hide, JSON.stringify([...hidden]));
        render();
      }, `btn small chip t-${type}`, `Show or hide ${label.toLowerCase()} posts`);
      chip.setAttribute('aria-pressed', String(!hidden.has(type)));
      filters.append(chip);

      const pick = button(label, () => selectType(type), `btn small chip t-${type}`);
      pick.dataset.type = type;
      pick.setAttribute('role', 'radio');
      picker.append(pick);
    }
    selectType('prompt');

    let size = Number(localStorage.getItem(LS.size)) || 16;
    const applySize = () => {
      document.documentElement.style.setProperty('--text-size', `${size}px`);
      localStorage.setItem(LS.size, String(size));
    };
    $('#smaller').addEventListener('click', () => { size = Math.max(11, size - 2); applySize(); });
    $('#bigger').addEventListener('click', () => { size = Math.min(34, size + 2); applySize(); });
    applySize();

    $('#send').addEventListener('click', send);
    $('#clear-board').addEventListener('click', clearBoard);
    $('#wipe-history').addEventListener('click', onWipe);
    $('#post-body').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); }
    });
    $('#teacher-btn').addEventListener('click', () => (isTeacher() ? logout() : openLogin()));
    $('#login-form').addEventListener('submit', onLogin);
    $('#repo-name').textContent = `${C.owner}/${C.repo}`;

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) { unread = 0; updateTitle(); poll(); }
    });
  }

  function selectType(type) {
    currentType = type;
    for (const b of document.querySelectorAll('#type-picker .chip')) {
      const on = b.dataset.type === type;
      b.setAttribute('aria-pressed', String(on));
      b.setAttribute('aria-checked', String(on));
    }
    $('#post-lang').hidden = type !== 'code';
  }

  // ---------- Start ----------
  const svg = birdSvg();
  $('#logo').innerHTML = svg;
  $('#favicon').href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  setupControls();
  if (location.hash === '#teach' && !isTeacher()) openLogin();
  applyRole();
  listen();
})();
