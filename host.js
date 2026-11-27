/* 업무일지 웹앱 — 깃허브 저장소를 볼트처럼 쓰는 바탕 코드
   - 기기 안(IndexedDB)에 사본을 두고, 고친 내용은 먼저 기기에 저장한 뒤 깃허브로 올린다.
   - 업무일지 앱(app.html)은 옵시디언 플러그인 때와 같은 방식(window.__worklogHost)으로 파일을 읽고 쓴다.
   - 토큰은 이 기기 브라우저에만 저장한다. */
(function () {
  "use strict";
  const $ = s => document.querySelector(s);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const NFC = p => String(p).normalize("NFC");
  const isLocalOnly = p => p.split("/").some(s => s.startsWith("."));
  const TEXT_EXT = /\.(md|txt|csv|json|css|js|html?|svg|log|canvas|base)$/i;
  const MAX_FILE = 25 * 1024 * 1024;
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const deviceDefault = /iPhone/.test(navigator.userAgent) ? "아이폰" : isIOS ? "아이패드" : /Mac/.test(navigator.platform) ? "맥" : "PC";

  /* ---------------- 설정 ---------------- */
  const LS = {
    get(k, d) { try { const v = localStorage.getItem("wl-" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem("wl-" + k, JSON.stringify(v)); } catch { } },
    del(k) { try { localStorage.removeItem("wl-" + k); } catch { } },
  };
  const ownerGuess = location.hostname.endsWith(".github.io") ? location.hostname.split(".")[0] : "";
  let cfg = Object.assign({ owner: ownerGuess, repo: "worklog-data", collab: "worklog-collab", branch: "", vault: "IOS", device: deviceDefault }, LS.get("cfg", {}));
  let token = LS.get("token", "");

  /* ---------------- IndexedDB ---------------- */
  let dbp = null;
  function db() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open("worklog-web", 1);
      r.onupgradeneeded = () => { const d = r.result; d.createObjectStore("files"); d.createObjectStore("meta"); d.createObjectStore("bin"); };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function idb(store, mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode), s = t.objectStore(store); let out;
      const r = fn(s); if (r) r.onsuccess = () => { out = r.result; };
      t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  }
  const metaGet = k => idb("meta", "readonly", s => s.get(k));
  const metaSet = (k, v) => idb("meta", "readwrite", s => s.put(v, k));
  const binGet = k => idb("bin", "readonly", s => s.get(k));
  const binSet = (k, v) => idb("bin", "readwrite", s => s.put(v, k));

  /* 파일 기록: {path, text, bin, sha, base, dirty, deleted, size, mtime, loaded, conflict} */
  const files = new Map();
  const dirs = new Set();
  let saveQ = new Set(), saveT = null;
  function persist(rec) { saveQ.add(rec.path); clearTimeout(saveT); saveT = setTimeout(flushPersist, 300); }
  async function flushPersist() {
    const paths = [...saveQ]; saveQ.clear();
    if (!paths.length) return;
    await idb("files", "readwrite", s => { for (const p of paths) { const r = files.get(p); if (r) s.put(r, p); else s.delete(p); } });
  }
  async function loadLocal() {
    const all = await idb("files", "readonly", s => s.getAll());
    files.clear();
    for (const r of all || []) files.set(r.path, r);
    for (const d of (await metaGet("dirs")) || []) dirs.add(d);
  }

  /* ---------------- 깃허브 API ---------------- */
  class Offline extends Error { constructor(m) { super(m || "인터넷 또는 깃허브에 연결할 수 없습니다"); this.offline = true; } }
  async function gh(method, path, body, opt = {}) {
    let r;
    try {
      r = await fetch("https://api.github.com" + path, {
        method, cache: "no-store",
        headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) { throw new Offline(); }
    const exp = r.headers.get("github-authentication-token-expiration");
    if (exp) LS.set("tokenExp", exp);
    if (opt.ok && opt.ok.includes(r.status)) return { status: r.status, data: r.status === 204 ? null : await r.json().catch(() => null) };
    if (!r.ok) {
      let msg = ""; try { msg = (await r.json()).message || ""; } catch { }
      const e = new Error(`깃허브 오류 ${r.status}: ${msg}`); e.status = r.status;
      if (r.status === 401) e.message = "토큰이 맞지 않거나 만료되었습니다. 설정에서 토큰을 다시 넣어 주세요.";
      if (r.status === 403 && /rate limit/i.test(msg)) e.message = "깃허브 사용 한도에 잠시 걸렸습니다. 몇 분 뒤 다시 동기화합니다.";
      throw e;
    }
    const data = r.status === 204 ? null : await r.json();
    return opt.ok ? { status: r.status, data } : data;
  }
  const R = () => `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`;
  const encPath = p => p.split("/").map(encodeURIComponent).join("/");
  const b64ToBytes = b => { const s = atob(b.replace(/\n/g, "")); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
  const bytesToB64 = u => { let s = ""; const C = 0x8000; for (let i = 0; i < u.length; i += C) s += String.fromCharCode.apply(null, u.subarray(i, i + C)); return btoa(s); };
  const utf8 = new TextDecoder("utf-8");
  async function fetchBlob(sha) { const j = await gh("GET", `${R()}/git/blobs/${sha}`); return b64ToBytes(j.content || ""); }

  /* ---------------- 상태 표시 ---------------- */
  const state = { online: navigator.onLine, syncing: false, error: "", lastSync: LS.get("lastSync", 0), conflicts: [], ready: false };
  function pending() { let n = 0; for (const r of files.values()) if (r.dirty && !r.local) n++; return n; }
  function renderPill() {
    const el = $("#pill"); if (!el) return;
    const n = pending(), c = state.conflicts.length;
    let cls = "ok", txt = "동기화됨";
    if (c) { cls = "warn"; txt = `충돌 ${c}건 · 눌러서 고르기`; }
    else if (state.syncing) { cls = "busy"; txt = "동기화 중…"; }
    else if (!state.online || state.error === "offline") { cls = "off"; txt = n ? `오프라인 · 대기 ${n}건` : "오프라인"; }
    else if (state.error) { cls = "err"; txt = "동기화 오류"; }
    else if (n) { cls = "busy"; txt = `대기 ${n}건`; }
    el.className = "pill " + cls; el.textContent = txt;
    el.title = state.error && state.error !== "offline" ? state.error : (state.lastSync ? "마지막 동기화 " + new Date(state.lastSync).toLocaleString() : "");
  }
  function toast(msg, ms = 3500) { const t = $("#htoast"); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, ms); }

  /* ---------------- 파일 읽기/쓰기 (앱이 부름) ---------------- */
  const vfs = {
    stat(p) {
      p = NFC(p);
      const r = files.get(p);
      if (r && !r.deleted) return { type: "file", size: r.size || 0, mtime: r.mtime || 0 };
      if (!p || dirs.has(p)) return { type: "folder" };
      const pre = p + "/";
      for (const [k, v] of files) if (!v.deleted && k.startsWith(pre)) return { type: "folder" };
      return null;
    },
    list(dir) {
      dir = NFC(dir); const pre = dir ? dir + "/" : ""; const fo = new Set(), fi = new Set();
      for (const [k, v] of files) {
        if (v.deleted || !k.startsWith(pre)) continue;
        const rest = k.slice(pre.length), i = rest.indexOf("/");
        if (i < 0) fi.add(rest); else fo.add(rest.slice(0, i));
      }
      for (const d of dirs) if (d.startsWith(pre)) { const rest = d.slice(pre.length); if (rest) fo.add(rest.split("/")[0]); }
      return { folders: [...fo], files: [...fi] };
    },
    async readText(p) {
      p = NFC(p); const r = files.get(p);
      if (!r || r.deleted) throw domErr("NotFoundError", "파일 없음: " + p);
      if (r.text != null) return r.text;
      if (r.bin) return utf8.decode(await vfs.readBin(p));
      if (!r.sha) return "";
      const bytes = await fetchBlob(r.sha).catch(e => { throw e.offline ? domErr("NotReadableError", "오프라인이라 아직 받지 못한 파일입니다: " + p) : e; });
      r.text = r.base = utf8.decode(bytes); r.loaded = true; persist(r);
      return r.text;
    },
    async readBin(p) {
      p = NFC(p); const r = files.get(p);
      if (!r || r.deleted) throw domErr("NotFoundError", "파일 없음: " + p);
      if (r.text != null && !r.bin) return new TextEncoder().encode(r.text);
      const key = r.sha || ("local:" + p);
      let b = await binGet(key);
      if (!b && r.sha) { b = await fetchBlob(r.sha); await binSet(r.sha, b); }
      return b || new Uint8Array(0);
    },
    writeText(p, text) {
      p = NFC(p);
      let r = files.get(p);
      if (!r) { r = { path: p, text: null, bin: false, sha: null, base: null, dirty: false, deleted: false, size: 0, mtime: 0, loaded: true }; files.set(p, r); }
      if (!r.deleted && r.text === text && !r.bin) return;
      r.text = text; r.bin = false; r.deleted = false; r.size = text.length; r.mtime = Date.now(); r.loaded = true;
      r.local = isLocalOnly(p);
      r.dirty = r.local ? false : (r.sha ? text !== r.base : true);
      persist(r); renderPill(); scheduleSync();
    },
    async writeBin(p, bytes) {
      p = NFC(p);
      let r = files.get(p) || { path: p, sha: null, base: null };
      Object.assign(r, { text: null, bin: true, deleted: false, size: bytes.length, mtime: Date.now(), loaded: true, local: isLocalOnly(p), dirty: !isLocalOnly(p) });
      files.set(p, r); await binSet("local:" + p, bytes); r.newBin = true;
      persist(r); renderPill(); scheduleSync();
    },
    remove(p, recursive) {
      p = NFC(p);
      const hit = [];
      const r = files.get(p); if (r && !r.deleted) hit.push(r);
      if (recursive) for (const [k, v] of files) if (k.startsWith(p + "/") && !v.deleted) hit.push(v);
      for (const d of [...dirs]) if (d === p || d.startsWith(p + "/")) dirs.delete(d);
      metaSet("dirs", [...dirs]);
      for (const x of hit) {
        if (!x.sha || x.local) files.delete(x.path), saveQ.add(x.path);
        else { x.deleted = true; x.dirty = true; x.text = null; }
        persist(x);
      }
      renderPill(); scheduleSync();
    },
    mkdir(p) { p = NFC(p); if (p) { dirs.add(p); metaSet("dirs", [...dirs]); } },
  };
  function domErr(name, msg) { const e = new Error(msg || name); e.name = name; return e; }
  const baseName = p => p.split("/").pop();

  class FileH {
    constructor(path) { this.kind = "file"; this._p = path; this.name = baseName(path); }
    async getFile() {
      const p = this._p, st = vfs.stat(p) || {};
      return {
        name: this.name, size: st.size || 0, lastModified: st.mtime || 0, type: "",
        text: () => vfs.readText(p),
        arrayBuffer: async () => { const u = await vfs.readBin(p); return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength); },
      };
    }
    async createWritable() {
      const p = this._p; let parts = [], bin = false;
      return {
        write: async d => {
          // 앱은 iframe 안이라 Blob·ArrayBuffer가 다른 창 것: instanceof 대신 모양으로 구분
          const tag = Object.prototype.toString.call(d);
          const isBlob = !!d && typeof d === "object" && typeof d.arrayBuffer === "function" && typeof d.size === "number";
          if (d && typeof d === "object" && "data" in d && !isBlob) { d = d.data; }
          const tag2 = Object.prototype.toString.call(d), isBlob2 = !!d && typeof d === "object" && typeof d.arrayBuffer === "function" && typeof d.size === "number";
          if (typeof d === "string") parts.push(d);
          else if (isBlob2) { bin = true; parts.push(new Uint8Array(await d.arrayBuffer())); }
          else if (tag2 === "[object ArrayBuffer]") { bin = true; parts.push(new Uint8Array(d)); }
          else if (ArrayBuffer.isView(d) || (d && d.buffer && typeof d.byteLength === "number")) { bin = true; parts.push(new Uint8Array(d.buffer, d.byteOffset, d.byteLength)); }
          else if (d != null) throw new Error("알 수 없는 쓰기 형식: " + tag);
        },
        close: async () => {
          if (!bin) return vfs.writeText(p, parts.join(""));
          const enc = new TextEncoder(), chunks = parts.map(x => typeof x === "string" ? enc.encode(x) : x);
          const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0)); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
          if (!TEXT_EXT.test(p)) return vfs.writeBin(p, out);
          return vfs.writeText(p, utf8.decode(out));
        },
        abort: async () => { parts = []; },
      };
    }
    async queryPermission() { return "granted"; }
    async requestPermission() { return "granted"; }
    async isSameEntry(o) { return !!o && o._p === this._p; }
  }
  class DirH {
    constructor(path, name) { this.kind = "directory"; this._p = path; this.name = name || baseName(path); }
    _c(n) { return NFC(this._p ? this._p + "/" + n : n); }
    async getDirectoryHandle(n, o = {}) {
      const p = this._c(n), st = vfs.stat(p);
      if (st && st.type === "folder") return new DirH(p);
      if (st) throw domErr("TypeMismatchError");
      if (o.create) { vfs.mkdir(p); return new DirH(p); }
      throw domErr("NotFoundError", "폴더 없음: " + p);
    }
    async getFileHandle(n, o = {}) {
      const p = this._c(n), st = vfs.stat(p);
      if (st && st.type === "file") return new FileH(p);
      if (st) throw domErr("TypeMismatchError");
      if (o.create) { vfs.writeText(p, ""); return new FileH(p); }
      throw domErr("NotFoundError", "파일 없음: " + p);
    }
    async *entries() {
      const l = vfs.list(this._p);
      for (const f of l.folders) yield [f, new DirH(this._c(f))];
      for (const f of l.files) yield [f, new FileH(this._c(f))];
    }
    async *keys() { for await (const [n] of this.entries()) yield n; }
    async *values() { for await (const [, h] of this.entries()) yield h; }
    [Symbol.asyncIterator]() { return this.entries(); }
    async removeEntry(n, o = {}) {
      const p = this._c(n), st = vfs.stat(p);
      if (!st) throw domErr("NotFoundError");
      vfs.remove(p, st.type === "folder" ? !!o.recursive || true : false);
    }
    async resolve(h) { if (!h || !h._p.startsWith(this._p)) return null; return h._p.slice(this._p ? this._p.length + 1 : 0).split("/"); }
    async queryPermission() { return "granted"; }
    async requestPermission() { return "granted"; }
    async isSameEntry(o) { return !!o && o._p === this._p; }
  }

  /* ---------------- 동기화 ---------------- */
  let syncT = null, syncAgain = false;
  function scheduleSync(ms = 2500) { clearTimeout(syncT); syncT = setTimeout(() => sync(), ms); }
  async function getHead() {
    const r = await gh("GET", `${R()}/git/ref/heads/${encodeURIComponent(cfg.branch)}`, null, { ok: [404, 409] });
    if (r.status === 404 || r.status === 409) return null;
    return r.data.object.sha;
  }
  async function ensureBranch() {
    if (!cfg.branch) { const repo = await gh("GET", R()); cfg.branch = repo.default_branch || "main"; LS.set("cfg", cfg); }
    let head = await getHead();
    if (!head) {
      await gh("PUT", `${R()}/contents/${encPath(".worklog-init")}`, { message: "업무일지 저장소 시작", content: btoa("worklog"), branch: cfg.branch });
      head = await getHead();
    }
    return head;
  }
  async function remoteTree(commitSha) {
    const c = await gh("GET", `${R()}/git/commits/${commitSha}`);
    const t = await gh("GET", `${R()}/git/trees/${c.tree.sha}?recursive=1`);
    const m = new Map();
    for (const e of t.tree) if (e.type === "blob") m.set(NFC(e.path), { sha: e.sha, size: e.size || 0, raw: e.path });
    return { tree: c.tree.sha, map: m };
  }
  async function pMap(list, n, fn) { let i = 0; const run = async () => { while (i < list.length) { const k = i++; await fn(list[k], k); } }; await Promise.all(Array.from({ length: Math.min(n, list.length) }, run)); }

  let progressCb = null;
  async function pull(head) {
    const known = await metaGet("head");
    if (known === head) return { changed: 0 };
    const { map } = await remoteTree(head);
    let changed = 0; const fetchList = [], mergeList = [];
    for (const [p, e] of map) {
      if (isLocalOnly(p)) continue;
      const r = files.get(p);
      const isText = TEXT_EXT.test(p);
      if (!r) {
        const n = { path: p, text: null, bin: !isText, sha: e.sha, base: null, dirty: false, deleted: false, size: e.size, mtime: Date.now(), loaded: false };
        files.set(p, n); persist(n); changed++;
        if (isText && e.size < 3e6) fetchList.push(n);
        continue;
      }
      if (r.sha === e.sha) continue;
      if (r.conflict) continue;
      if (!r.dirty) {
        r.sha = e.sha; r.size = e.size; r.mtime = Date.now(); r.bin = !isText;
        if (isText) { r.text = r.base = null; r.loaded = false; fetchList.push(r); } else { r.text = null; }
        persist(r); changed++;
      } else mergeList.push([r, e]);
    }
    for (const [p, r] of [...files]) {
      if (r.local || map.has(p) || !r.sha) continue;
      if (r.dirty && !r.deleted) { r.sha = null; r.base = null; persist(r); toast(`다른 기기에서 지운 파일을 이 기기 내용으로 다시 만듭니다: ${baseName(p)}`); }
      else { files.delete(p); saveQ.add(p); persist({ path: p }); changed++; }
    }
    let done = 0; const total = fetchList.length;
    await pMap(fetchList, 8, async r => {
      const u = await fetchBlob(r.sha); r.text = r.base = utf8.decode(u); r.loaded = true; r.size = u.length; persist(r);
      done++; if (progressCb) progressCb(done, total); else if (total > 20 && done % 20 === 0) toast(`깃허브에서 받는 중 ${done}/${total}`, 60000);
    });
    for (const [r, e] of mergeList) {
      const remote = utf8.decode(await fetchBlob(e.sha));
      if (r.deleted) {
        if (remote === (r.base || "")) { r.sha = e.sha; persist(r); continue; }
        addConflict({ kind: "deledit", path: r.path, remote, sha: e.sha });
        continue;
      }
      if (r.bin) { addConflict({ kind: "bin", path: r.path, sha: e.sha }); continue; }
      const base = (r.base == null ? "" : r.base).split("\n"), local = (r.text || "").split("\n"), rem = remote.split("\n");
      const m = WLDiff.merge3(base, local, rem);
      if (m.conflicts.length) { addConflict({ kind: "text", path: r.path, remote, sha: e.sha, lines: m.lines, conflicts: m.conflicts }); continue; }
      const merged = m.lines.join("\n");
      r.text = merged; r.base = remote; r.sha = e.sha; r.dirty = merged !== remote; r.mtime = Date.now(); persist(r); changed++;
    }
    await flushPersist();
    await metaSet("head", head);
    return { changed };
  }
  function addConflict(c) {
    const r = files.get(c.path); if (r) { r.conflict = true; persist(r); }
    state.conflicts = state.conflicts.filter(x => x.path !== c.path).concat(c);
    metaSet("conflicts", state.conflicts);
  }

  async function push() {
    const list = [...files.values()].filter(r => r.dirty && !r.local && !r.conflict);
    if (!list.length) return false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const head = await ensureBranch();
      const known = await metaGet("head");
      if (known !== head) { const res = await pull(head); if (res.changed) refreshApp(); continue; }
      const cur = [...files.values()].filter(r => r.dirty && !r.local && !r.conflict);
      if (!cur.length) return false;
      const c = await gh("GET", `${R()}/git/commits/${head}`);
      const entries = [];
      for (const r of cur) {
        if (r.deleted) { if (r.sha) entries.push({ path: r.path, mode: "100644", type: "blob", sha: null }); continue; }
        if (r.bin) {
          const bytes = await binGet("local:" + r.path) || await binGet(r.sha);
          if (!bytes) continue;
          const b = await gh("POST", `${R()}/git/blobs`, { content: bytesToB64(bytes), encoding: "base64" });
          entries.push({ path: r.path, mode: "100644", type: "blob", sha: b.sha });
        } else entries.push({ path: r.path, mode: "100644", type: "blob", content: r.text || "" });
      }
      if (!entries.length) { cur.forEach(r => { r.dirty = false; persist(r); }); return false; }
      const tree = await gh("POST", `${R()}/git/trees`, { base_tree: c.tree.sha, tree: entries });
      const names = cur.map(r => baseName(r.path).replace(/\.md$/i, ""));
      const msg = `[${cfg.device}] ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` 외 ${names.length - 3}개` : ""}`;
      const commit = await gh("POST", `${R()}/git/commits`, { message: msg, tree: tree.sha, parents: [head] });
      const up = await gh("PATCH", `${R()}/git/refs/heads/${encodeURIComponent(cfg.branch)}`, { sha: commit.sha, force: false }, { ok: [422, 409] });
      if (up.status === 422 || up.status === 409) continue; // 그 사이 다른 기기가 올림 → 받아서 다시
      const { map } = await remoteTree(commit.sha);
      for (const r of cur) {
        if (r.deleted) { files.delete(r.path); saveQ.add(r.path); persist({ path: r.path }); continue; }
        const e = map.get(r.path); if (!e) continue;
        if (r.bin) { const b = await binGet("local:" + r.path); if (b) await binSet(e.sha, b); r.newBin = false; }
        r.sha = e.sha; r.base = r.bin ? null : r.text; r.dirty = false; persist(r);
      }
      await flushPersist();
      await metaSet("head", commit.sha);
      return true;
    }
    throw new Error("다른 기기와 동시에 올리는 중이라 잠시 뒤 다시 시도합니다.");
  }

  async function sync(opts = {}) {
    if (!token || !cfg.owner) return;
    if (state.syncing) { syncAgain = true; return; }
    state.syncing = true; state.error = ""; renderPill();
    try {
      const head = await ensureBranch();
      const res = await pull(head);
      await push();
      state.online = true; state.lastSync = Date.now(); LS.set("lastSync", state.lastSync);
      if (res.changed && state.ready) refreshApp();
      if (opts.loud) toast("동기화했습니다");
    } catch (e) {
      console.warn("sync", e);
      if (e.offline) { state.error = "offline"; state.online = false; }
      else { state.error = e.message; if (opts.loud || e.status === 401) toast(e.message, 6000); }
    } finally {
      state.syncing = false; renderPill();
      if (syncAgain) { syncAgain = false; scheduleSync(500); }
    }
  }
  function refreshApp() { try { const w = $("#app").contentWindow; if (w && w.__worklogRefresh) w.__worklogRefresh(); } catch { } }

  /* ---------------- 충돌 고르기 창 ---------------- */
  function openConflicts() {
    if (!state.conflicts.length) return;
    const box = $("#conf .body");
    box.innerHTML = state.conflicts.map((c, ci) => {
      const name = esc(c.path);
      if (c.kind === "deledit") return `<section data-ci="${ci}"><h3>${name}</h3><p class="note">이 기기에서는 지웠는데, 다른 곳에서 내용이 바뀌었습니다. 깃허브 쪽 파일은 그대로 둡니다.</p><label class="row del"><input type="checkbox" data-k="delfile"> 그래도 이 파일 지우기</label></section>`;
      if (c.kind === "bin") return `<section data-ci="${ci}"><h3>${name}</h3><p class="note">사진·파일이 양쪽에서 바뀌었습니다. 깃허브 쪽을 그대로 둡니다.</p><label class="row add"><input type="checkbox" data-k="keepbin"> 이 기기의 파일로 바꾸기</label></section>`;
      return `<section data-ci="${ci}"><h3>${name}</h3>` + c.conflicts.map((k, ki) => `
        <div class="hunk"><div class="remote">${k.remote.map(l => `<div>${esc(l) || "&nbsp;"}</div>`).join("") || '<div class="muted">(깃허브 쪽은 비어 있음)</div>'}</div>
        ${k.add.map((l, j) => `<label class="row add"><input type="checkbox" data-k="add" data-ki="${ki}" data-j="${j}"> <b>살리기</b> ${esc(l) || "(빈 줄)"}</label>`).join("")}
        ${k.del.map((l, j) => `<label class="row del"><input type="checkbox" data-k="del" data-ki="${ki}" data-j="${j}"> <b>지우기</b> ${esc(l) || "(빈 줄)"}</label>`).join("")}
        </div>`).join("") + `</section>`;
    }).join("");
    $("#conf").hidden = false;
  }
  function applyConflicts() {
    const secs = [...document.querySelectorAll("#conf section")];
    for (const sec of secs) {
      const c = state.conflicts[+sec.dataset.ci], r = files.get(c.path);
      const on = sel => [...sec.querySelectorAll(sel)];
      if (c.kind === "deledit") {
        const del = on('[data-k="delfile"]')[0].checked;
        if (r) { if (del) { r.deleted = true; r.dirty = true; } else { r.deleted = false; r.text = r.base = c.remote; r.dirty = false; } r.sha = c.sha; r.conflict = false; persist(r); }
      } else if (c.kind === "bin") {
        const keep = on('[data-k="keepbin"]')[0].checked;
        if (r) { r.sha = c.sha; r.dirty = keep; r.conflict = false; persist(r); }
      } else {
        const pick = c.conflicts.map(k => ({ add: k.add.map(() => false), del: k.del.map(() => false) }));
        for (const i of on("input:checked")) pick[+i.dataset.ki][i.dataset.k][+i.dataset.j] = true;
        const text = WLDiff.resolveConflicts(c.lines, c.conflicts, pick).join("\n");
        if (r) { r.text = text; r.base = c.remote; r.sha = c.sha; r.dirty = text !== c.remote; r.deleted = false; r.conflict = false; r.mtime = Date.now(); persist(r); }
      }
    }
    state.conflicts = []; metaSet("conflicts", []);
    $("#conf").hidden = true; renderPill(); refreshApp(); scheduleSync(300);
    toast("고른 내용으로 정리했습니다");
  }

  /* ---------------- 맥 크롬: 볼트에서 올리기 / 볼트로 백업 ---------------- */
  const canVault = !!window.showDirectoryPicker && !isIOS;
  async function pickVault() {
    let h = await metaGet("vaultHandle");
    if (h) {
      try { if ((await h.queryPermission({ mode: "readwrite" })) === "granted" || (await h.requestPermission({ mode: "readwrite" })) === "granted") return h; } catch { }
    }
    h = await window.showDirectoryPicker({ id: "worklog-vault", mode: "readwrite" });
    await metaSet("vaultHandle", h);
    return h;
  }
  async function walkVault(dir, pre, out) {
    for await (const [n, h] of dir.entries()) {
      if (n.startsWith(".")) continue;
      const p = pre + n;
      if (h.kind === "directory") await walkVault(h, p + "/", out); else out.push([NFC(p), h]);
    }
    return out;
  }
  async function vaultUpload() {
    const root = await pickVault();
    toast("볼트 파일 목록을 읽는 중…", 60000);
    const all = await walkVault(root, "", []);
    const list = [], skipped = [];
    let size = 0;
    for (const [p, h] of all) { const f = await h.getFile(); if (f.size > MAX_FILE) { skipped.push(p); continue; } list.push([p, f]); size += f.size; }
    if (!confirm(`볼트 "${root.name}"의 파일 ${list.length}개 (${(size / 1048576).toFixed(1)}MB)를 깃허브 데이터 저장소로 올립니다.\n같은 이름의 파일은 볼트 내용으로 바뀝니다.${skipped.length ? `\n25MB가 넘는 ${skipped.length}개는 건너뜁니다.` : ""}\n\n계속할까요?`)) { $("#htoast").hidden = true; return; }
    const head = await ensureBranch();
    const c = await gh("GET", `${R()}/git/commits/${head}`);
    let base = c.tree.sha, done = 0;
    const entries = [];
    const texts = new Map();
    await pMap(list, 4, async ([p, f]) => {
      if (TEXT_EXT.test(p)) { const t = await f.text(); texts.set(p, t); entries.push({ path: p, mode: "100644", type: "blob", content: t }); }
      else { const b = await gh("POST", `${R()}/git/blobs`, { content: bytesToB64(new Uint8Array(await f.arrayBuffer())), encoding: "base64" }); entries.push({ path: p, mode: "100644", type: "blob", sha: b.sha }); }
      done++; if (done % 10 === 0) toast(`올리는 중 ${done}/${list.length}`, 60000);
    });
    for (let i = 0; i < entries.length; i += 200) {
      const t = await gh("POST", `${R()}/git/trees`, { base_tree: base, tree: entries.slice(i, i + 200) });
      base = t.sha;
      toast(`정리하는 중 ${Math.min(i + 200, entries.length)}/${entries.length}`, 60000);
    }
    const commit = await gh("POST", `${R()}/git/commits`, { message: `[${cfg.device}] 볼트에서 올리기 (${entries.length}개)`, tree: base, parents: [head] });
    await gh("PATCH", `${R()}/git/refs/heads/${encodeURIComponent(cfg.branch)}`, { sha: commit.sha, force: false });
    /* 방금 올린 내용은 이 기기에도 그대로 넣는다 (다시 내려받지 않음) */
    if ((await metaGet("head")) === head) {
      toast("이 기기에 정리하는 중…", 60000);
      const { map } = await remoteTree(commit.sha);
      for (const [p, e] of map) {
        if (isLocalOnly(p)) continue;
        const old = files.get(p); if (old && old.dirty) continue;
        const t = texts.get(p);
        const r = { path: p, text: t ?? null, base: t ?? null, bin: t == null && !TEXT_EXT.test(p), sha: e.sha, dirty: false, deleted: false, size: e.size, mtime: Date.now(), loaded: t != null };
        files.set(p, r); persist(r);
      }
      await flushPersist();
      await metaSet("head", commit.sha);
    }
    await sync();
    toast(`볼트 파일 ${entries.length}개를 올렸습니다`, 6000);
    reloadApp();
  }
  async function vaultBackup() {
    if (pending()) await sync();
    const root = await pickVault();
    toast("볼트와 비교하는 중…", 60000);
    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    let wrote = 0, same = 0; const fail = [];
    const getDir = async (base, parts, create) => { let d = base; for (const x of parts) d = await d.getDirectoryHandle(x, { create }); return d; };
    const list = [...files.values()].filter(r => !r.deleted && !r.local && !r.conflict);
    let i = 0;
    for (const r of list) {
      i++; if (i % 25 === 0) toast(`볼트와 비교하는 중 ${i}/${list.length}`, 60000);
      try {
        const parts = r.path.split("/"), name = parts.pop();
        const newBytes = r.bin ? await vfs.readBin(r.path) : new TextEncoder().encode(await vfs.readText(r.path));
        let dir = null, old = null;
        try { dir = await getDir(root, parts, false); old = await (await dir.getFileHandle(name)).getFile(); } catch { }
        if (old && old.size === newBytes.length) {
          const ob = new Uint8Array(await old.arrayBuffer());
          if (ob.every((v, k) => v === newBytes[k])) { same++; continue; }
        }
        if (old) {
          const bdir = await getDir(root, [".업무일지-백업", today, ...parts], true);
          const w0 = await (await bdir.getFileHandle(name, { create: true })).createWritable(); await w0.write(await old.arrayBuffer()); await w0.close();
        }
        if (!dir) dir = await getDir(root, parts, true);
        const w = await (await dir.getFileHandle(name, { create: true })).createWritable(); await w.write(newBytes); await w.close();
        wrote++;
      } catch (e) { console.warn(r.path, e); fail.push(r.path); }
    }
    toast(`볼트로 백업: ${wrote}개 바꿈 · ${same}개 같음${fail.length ? ` · 실패 ${fail.length}개` : ""}${wrote ? " · 원래 파일은 .업무일지-백업에 보관" : ""}`, 8000);
  }

  /* ---------------- 화면: 로그인, 메뉴 ---------------- */
  function showLogin(msg) {
    $("#login").hidden = false; $("#menu").hidden = true;
    $("#fOwner").value = cfg.owner || ""; $("#fRepo").value = cfg.repo; $("#fCollab").value = cfg.collab;
    $("#fVault").value = cfg.vault; $("#fDevice").value = cfg.device; $("#fToken").value = "";
    $("#loginMsg").textContent = msg || "";
  }
  async function doLogin(ev) {
    ev.preventDefault();
    const t = $("#fToken").value.trim() || token;
    const next = { ...cfg, owner: $("#fOwner").value.trim(), repo: $("#fRepo").value.trim() || "worklog-data", collab: $("#fCollab").value.trim(), vault: $("#fVault").value.trim() || "IOS", device: $("#fDevice").value.trim() || deviceDefault };
    if (!next.owner || !t) { $("#loginMsg").textContent = "깃허브 아이디와 토큰을 넣어 주세요."; return; }
    $("#loginMsg").textContent = "확인하는 중…";
    const changedRepo = next.owner !== cfg.owner || next.repo !== cfg.repo;
    const oldTok = token; token = t;
    try {
      const prevCfg = cfg; cfg = next; cfg.branch = changedRepo ? "" : prevCfg.branch;
      const repo = await gh("GET", R());
      if (!repo.permissions || !repo.permissions.push) throw new Error("이 토큰으로는 저장소에 쓸 수 없습니다. 토큰의 Contents 권한을 Read and write 로 해 주세요.");
      cfg.branch = repo.default_branch || "main";
    } catch (e) {
      token = oldTok;
      $("#loginMsg").textContent = e.offline ? "인터넷에 연결된 뒤 다시 눌러 주세요." : e.status === 404 ? "저장소를 찾지 못했습니다. 아이디·저장소 이름과, 토큰에 이 저장소를 골랐는지 확인해 주세요." : e.message;
      return;
    }
    if (changedRepo) { files.clear(); dirs.clear(); await idb("files", "readwrite", s => s.clear()); await metaSet("head", null); await metaSet("dirs", []); }
    LS.set("cfg", cfg); LS.set("token", token);
    $("#login").hidden = true;
    await start();
  }
  function logout() {
    const n = pending();
    if (!confirm((n ? `아직 깃허브로 보내지 못한 변경이 ${n}건 있습니다. 로그아웃하면 이 기기에서 사라집니다.\n\n` : "") + "이 기기에서 토큰과 저장된 사본을 지울까요?")) return;
    LS.del("token"); token = "";
    indexedDB.deleteDatabase("worklog-web");
    location.reload();
  }
  function openMenu() {
    if (state.conflicts.length) return openConflicts();
    const exp = LS.get("tokenExp", "");
    const days = exp ? Math.floor((new Date(exp.replace(" UTC", "Z").replace(" ", "T")) - Date.now()) / 864e5) : null;
    $("#mInfo").innerHTML = `<div><b>${esc(cfg.owner)}/${esc(cfg.repo)}</b> · ${esc(cfg.device)}</div>
      <div>${state.lastSync ? "마지막 동기화 " + esc(new Date(state.lastSync).toLocaleString()) : "아직 동기화 전"} · 대기 ${pending()}건</div>
      ${state.error && state.error !== "offline" ? `<div class="err">${esc(state.error)}</div>` : ""}
      ${days != null && days <= 30 ? `<div class="err">토큰이 ${days}일 뒤 만료됩니다. 새 토큰을 만들어 「설정」에서 넣어 주세요.</div>` : ""}`;
    $("#mVault").hidden = !canVault; $("#mUpload").hidden = !canVault;
    $("#menu").hidden = false;
  }

  /* ---------------- 시작 ---------------- */
  let appLoaded = false;
  function reloadApp() { appLoaded = false; loadApp(); }
  function loadApp() {
    if (appLoaded) return; appLoaded = true;
    window.__worklogHost = {
      web: true,
      root: new DirH("", cfg.vault || "IOS"),
      vaultName: cfg.vault || "IOS",
      isMobile: isIOS,
      openLink: t => { if (t) location.href = `obsidian://open?vault=${encodeURIComponent(cfg.vault)}&file=${encodeURIComponent(String(t).replace(/\.md$/i, ""))}`; },
      openFile: async p => {
        p = NFC(p);
        if (/\.md$/i.test(p)) { location.href = `obsidian://open?vault=${encodeURIComponent(cfg.vault)}&file=${encodeURIComponent(p.replace(/\.md$/i, ""))}`; return; }
        const w = window.open("", "_blank");
        try {
          const u = await vfs.readBin(p);
          const type = /\.pdf$/i.test(p) ? "application/pdf" : /\.png$/i.test(p) ? "image/png" : /\.jpe?g$/i.test(p) ? "image/jpeg" : /\.html?$/i.test(p) ? "text/html;charset=utf-8" : "application/octet-stream";
          const url = URL.createObjectURL(new Blob([u], { type }));
          if (w) w.location.href = url; else location.href = url;
        } catch (e) { if (w) w.close(); toast("열지 못했습니다: " + e.message); }
      },
      reorganize: null,
      readAbs: null,
    };
    const f = $("#app");
    const iosApp = (navigator.standalone === true || matchMedia("(display-mode: standalone)").matches) && /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
    if (iosApp) f.addEventListener("load", () => { try { f.contentDocument.documentElement.classList.add("ios-app"); } catch { } });
    f.src = "app.html?v=" + (window.WL_VERSION || "");
    f.hidden = false;
    state.ready = true;
  }
  async function start() {
    $("#boot").hidden = false; $("#bootMsg").textContent = "기기에 저장된 내용을 여는 중…";
    await loadLocal();
    state.conflicts = (await metaGet("conflicts")) || [];
    renderPill();
    const first = !(await metaGet("head"));
    if (first) {
      $("#bootMsg").textContent = "깃허브에서 처음 내려받는 중…";
      progressCb = (d, t) => { $("#bootMsg").textContent = `깃허브에서 처음 내려받는 중… ${d}/${t}`; };
      await sync();
      progressCb = null;
      if (state.error && state.error !== "offline" && !files.size) { $("#bootMsg").textContent = state.error; }
    } else sync();
    $("#boot").hidden = true;
    const hasMain = [...files.keys()].some(p => /(^|\/)- 0 업무일지\.md$/.test(p));
    if (!hasMain && !state.error) {
      $("#empty").hidden = false;
      $("#emptyUpload").hidden = !canVault;
      $("#emptyHint").textContent = canVault ? "맥 크롬이라면 아래 버튼으로 옵시디언 볼트 파일을 한 번에 올릴 수 있습니다." : "맥 크롬에서 이 앱을 열고 「볼트에서 올리기」를 한 번 해 주세요.";
      return;
    }
    loadApp();
  }

  function bind() {
    $("#loginForm").addEventListener("submit", doLogin);
    $("#pill").addEventListener("click", openMenu);
    $("#mClose").onclick = () => $("#menu").hidden = true;
    $("#mSync").onclick = () => { $("#menu").hidden = true; sync({ loud: true }); };
    $("#mSettings").onclick = () => showLogin();
    $("#mLogout").onclick = logout;
    $("#mVault").onclick = () => { $("#menu").hidden = true; vaultBackup().catch(e => toast("백업 실패: " + e.message, 6000)); };
    $("#mUpload").onclick = () => { $("#menu").hidden = true; vaultUpload().catch(e => toast("올리기 실패: " + e.message, 8000)); };
    $("#emptyUpload").onclick = () => vaultUpload().then(() => { $("#empty").hidden = true; }).catch(e => toast("올리기 실패: " + e.message, 8000));
    $("#emptyRetry").onclick = async () => { await sync({ loud: true }); if ([...files.keys()].some(p => /(^|\/)- 0 업무일지\.md$/.test(p))) { $("#empty").hidden = true; loadApp(); } };
    $("#confAll").onclick = () => document.querySelectorAll("#conf input[type=checkbox]").forEach(i => i.checked = true);
    $("#confNone").onclick = () => document.querySelectorAll("#conf input[type=checkbox]").forEach(i => i.checked = false);
    $("#confApply").onclick = applyConflicts;
    $("#confLater").onclick = () => $("#conf").hidden = true;
    $("#loginCancel").onclick = () => { if (token) $("#login").hidden = true; };
    window.addEventListener("online", () => { state.online = true; sync(); });
    window.addEventListener("offline", () => { state.online = false; renderPill(); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
    window.addEventListener("focus", () => sync());
    setInterval(() => { if (!document.hidden) sync(); }, 60000);
    window.addEventListener("beforeunload", e => { flushPersist(); });
  }

  bind();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => { });
  if (!token || !cfg.owner) showLogin(); else start();
  window.__wl = { files, vfs, sync, state, cfg: () => cfg };
})();
