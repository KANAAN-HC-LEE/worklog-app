/* ---------- 깃허브 동기화 (볼트 ↔ worklog-data 저장소) ----------
   옵시디언에서 고친 파일은 깃허브로 올리고, 웹앱에서 고친 파일은 볼트로 내려받는다.
   기준점: 이 기기가 마지막으로 맞춘 커밋(lastCommit). 그때와 비교해 바뀐 쪽을 따른다.
   양쪽 다 바뀐 파일은 더 최근에 고친 쪽을 남기고, 다른 쪽은 「_동기화 충돌/날짜 시각/경로」에 보관한다.
   1.9.1: 이 기기에서 직접 고치지 않았는데(store "edited"에 없음) 볼트 파일이 깃허브에 예전에 있던 내용과 똑같아졌다면
   아이클라우드·단축어 등이 옛 내용을 되살린 것으로 보고 올리지 않는다. 깃허브 최신 내용으로 맞추고 볼트 쪽은 「옛 내용」으로 보관. */
const SYNC_BACKUP_DIR = "_동기화 충돌";
const SYNC_MAX_BYTES = 50 * 1024 * 1024;
/* 깃허브에 올리지 않는 것: 점 경로, 충돌 보관 폴더, PDF·HTML(볼트에만 두고 옵시디언으로 봄) */
const syncSkip = p => p.split("/").some(s => s.startsWith(".")) || p === SYNC_BACKUP_DIR || p.startsWith(SYNC_BACKUP_DIR + "/") || /\.(pdf|html?)$/i.test(p);
const nfc = s => s.normalize("NFC");
/* 1.8.0: 개인 저장소 모드 — cfg().folder 가 있으면 그 폴더 아래만 맞춘다 (저장소 안 경로도 볼트와 같게 「0. 메인/…」).
   cfg().docs 가 참이면 PDF·HTML도 올린다 (개인 비공개 저장소용). 폴더 밖 파일은 볼트·저장소 모두 건드리지 않는다. */
function makeSkip(c){
  const folder = c && c.folder ? nfc(String(c.folder).replace(/^\/+|\/+$/g, "")) : "";
  const docs = !!(c && c.docs);
  return p => {
    const n = nfc(p);
    if (n.split("/").some(s => s.startsWith(".")) || n === SYNC_BACKUP_DIR || n.startsWith(SYNC_BACKUP_DIR + "/")) return true;
    if (!docs && /\.(pdf|html?)$/i.test(n)) return true;
    if (folder && !n.startsWith(folder + "/")) return true;
    return false;
  };
}

async function sha1Hex(u8){ const d = await crypto.subtle.digest("SHA-1", u8); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join(""); }
async function gitBlobSha(buf){
  const body = new Uint8Array(buf), head = new TextEncoder().encode("blob " + body.byteLength + "\0");
  const all = new Uint8Array(head.length + body.length); all.set(head); all.set(body, head.length);
  return sha1Hex(all);
}
function b64Encode(buf){
  const u = new Uint8Array(buf); let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64Decode(str){
  const s = atob(String(str).replace(/\s/g, "")), u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u.buffer;
}
const stampNow = d => { const p = n => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };

class GhSync {
  /* o.http(method, url, body) → { status, json }  (네트워크 오류면 throw)
     o.io: list() → [{path, mtime, size}], read(path) → ArrayBuffer, write(path, buf), remove(path)
     o.store: get(key), set(key, value)  (기기마다 따로: 토큰·기준점·해시 캐시)
     o.cfg(): { owner, repo, branch, token, folder?, docs? }
     o.confirm(text) → Promise<boolean>   o.now() → Date */
  constructor(o){ Object.assign(this, o); if (!this.now) this.now = () => new Date(); }
  skip(p){ return makeSkip(this.cfg())(p); }
  async api(method, path, body){
    const c = this.cfg();
    const r = await this.http(method, `https://api.github.com/repos/${c.owner}/${c.repo}${path}`, body);
    if (r.status >= 200 && r.status < 300) return r.json;
    const e = new Error(`깃허브 ${r.status}: ${(r.json && r.json.message) || ""}`); e.status = r.status; throw e;
  }
  async treeMap(treeSha){
    const t = await this.api("GET", `/git/trees/${treeSha}?recursive=1`);
    if (t.truncated) throw new Error("저장소 파일이 너무 많아 한 번에 읽지 못했습니다");
    const m = new Map();
    for (const e of t.tree) if (e.type === "blob") m.set(nfc(e.path), { path: e.path, sha: e.sha, mode: e.mode });
    return m;
  }
  async remoteDate(path, head){
    try{
      const l = await this.api("GET", `/commits?sha=${head}&path=${encodeURIComponent(path)}&per_page=1`);
      const c = l && l[0] && l[0].commit;
      return c ? new Date((c.committer && c.committer.date) || (c.author && c.author.date)).getTime() : 0;
    }catch{ return 0; }
  }
  /* 볼트 내용(sha)이 이 파일의 지난 깃허브 버전(최근 20번 안) 중 하나와 같은가 — 지금 깃허브 내용은 빼고 */
  async isOldVersion(R, sha, head){
    if (!R || !sha || sha === R.sha) return false;
    const enc = R.path.split("/").map(encodeURIComponent).join("/");
    let list;
    try{ list = await this.api("GET", `/commits?sha=${head}&path=${encodeURIComponent(R.path)}&per_page=20`); }catch{ return false; }
    for (const c of list || []){
      try{
        const f = await this.api("GET", `/contents/${enc}?ref=${c.sha}`);
        if (f && f.sha === sha) return true;
      }catch{ /* 그 버전에서 지워진 파일 등 */ }
    }
    return false;
  }
  async localState(){
    const cache = this.store.get("hashes") || {}, next = {}, map = new Map(), big = [], skip = makeSkip(this.cfg());
    for (const f of await this.io.list()){
      if (skip(f.path)) continue;
      if (f.size > SYNC_MAX_BYTES){ big.push(f.path); continue; }
      const key = nfc(f.path), c = cache[f.path];
      let sha;
      if (c && c[0] === f.mtime && c[1] === f.size) sha = c[2];
      else sha = await gitBlobSha(await this.io.read(f.path));
      next[f.path] = [f.mtime, f.size, sha];
      map.set(key, { path: f.path, sha, mtime: f.mtime });
    }
    this.store.set("hashes", next);
    return { map, big };
  }
  /* 한 번 맞추기. 다른 기기가 동시에 올려 밀리면 "retry" */
  async once(){
    const c = this.cfg(), branch = c.branch || "main";
    const ref = await this.api("GET", `/git/ref/heads/${encodeURIComponent(branch)}`);
    const head = ref.object.sha;
    const hc = await this.api("GET", `/git/commits/${head}`);
    const remote = await this.treeMap(hc.tree.sha);
    const last = this.store.get("lastCommit");
    let base = null;
    if (last === head) base = remote;
    else if (last){ try{ base = await this.treeMap((await this.api("GET", `/git/commits/${last}`)).tree.sha); }catch{ base = null; } }
    const { map: local, big } = await this.localState();
    const startedAt = this.now().getTime(), edited = Object.assign({}, this.store.get("edited") || {});
    const editedHere = L => !!(edited[L.path] || edited[nfc(L.path)]);

    const down = [], up = [], delL = [], delR = [], conflict = [], stale = [], skip = makeSkip(c);
    for (const key of new Set([...local.keys(), ...remote.keys()])){
      if (skip(key)) continue;
      const L = local.get(key), R = remote.get(key), B = base ? base.get(key) : undefined;
      const l = L && L.sha, r = R && R.sha, b = B && B.sha;
      if (l === r) continue;
      if (big.includes(L && L.path)) continue;
      if (base){
        if (l === b){ (r ? down : delL).push(key); continue; }     // 웹앱 쪽만 바뀜
        if (r === b){                                               // 옵시디언 쪽만 바뀜
          if (l && r && !editedHere(L) && await this.isOldVersion(R, l, head)){ stale.push(key); continue; }
          (l ? up : delR).push(key); continue;
        }
      }
      if (!l){ down.push(key); continue; }                          // 한쪽에만 있음 → 살린다
      if (!r){ up.push(key); continue; }
      if (!editedHere(L) && await this.isOldVersion(R, l, head)){ stale.push(key); continue; }
      conflict.push(key);
    }
    /* 한꺼번에 많이 지우려 하면 먼저 묻기 (아니면 지우지 않고 되살림) */
    if (delL.length + delR.length > 10){
      const ok = await this.confirm(`깃허브 동기화가 파일 ${delL.length + delR.length}개를 지우려고 합니다.\n` +
        (delL.length ? `볼트에서 지울 파일 ${delL.length}개 (웹앱에서 지워짐): ${delL.slice(0, 5).join(", ")}${delL.length > 5 ? " …" : ""}\n` : "") +
        (delR.length ? `깃허브에서 지울 파일 ${delR.length}개 (볼트에서 지워짐): ${delR.slice(0, 5).join(", ")}${delR.length > 5 ? " …" : ""}\n` : "") +
        `\n[확인] 지우기   [취소] 지우지 않고 양쪽에 다시 살리기`);
      if (!ok){ up.push(...delL); down.push(...delR); delL.length = 0; delR.length = 0; }
    }
    /* 양쪽 다 바뀐 파일: 더 최근 쪽을 남기고 다른 쪽은 보관 */
    const stamp = stampNow(this.now()), kept = [];
    for (const key of conflict){
      const L = local.get(key), R = remote.get(key);
      const rt = await this.remoteDate(R.path, head);
      const localWins = rt && L.mtime > rt;
      if (localWins){
        await this.backup(stamp, L.path, b64Decode((await this.api("GET", `/git/blobs/${R.sha}`)).content), "웹앱");
        up.push(key);
      } else {
        await this.backup(stamp, L.path, await this.io.read(L.path), "옵시디언");
        down.push(key);
      }
      kept.push({ path: L.path, kept: localWins ? "옵시디언" : "웹앱" });
    }
    /* 옛 내용으로 되돌아간 볼트 파일: 볼트 쪽은 보관하고 깃허브 최신 내용으로 */
    for (const key of stale){
      const L = local.get(key);
      await this.backup(stamp, L.path, await this.io.read(L.path), "옛 내용");
      down.push(key);
    }
    /* 내려받기 · 볼트에서 지우기 */
    for (const key of down){
      const R = remote.get(key), L = local.get(key);
      const blob = await this.api("GET", `/git/blobs/${R.sha}`);
      await this.io.write(L ? L.path : R.path, b64Decode(blob.content));
    }
    for (const key of delL) await this.io.remove(local.get(key).path);
    /* 올리기 · 깃허브에서 지우기 (커밋 하나) */
    let newHead = head;
    if (up.length || delR.length){
      const tree = [];
      for (const key of up){
        const L = local.get(key), R = remote.get(key);
        const b = await this.api("POST", "/git/blobs", { content: b64Encode(await this.io.read(L.path)), encoding: "base64" });
        tree.push({ path: R ? R.path : nfc(L.path), mode: (R && R.mode) || "100644", type: "blob", sha: b.sha });
      }
      for (const key of delR){ const R = remote.get(key); tree.push({ path: R.path, mode: R.mode || "100644", type: "blob", sha: null }); }
      const t = await this.api("POST", "/git/trees", { base_tree: hc.tree.sha, tree });
      const msg = `옵시디언에서 ${up.length ? `${up.length}개 고침` : ""}${up.length && delR.length ? ", " : ""}${delR.length ? `${delR.length}개 지움` : ""}`;
      const cm = await this.api("POST", "/git/commits", { message: msg, tree: t.sha, parents: [head] });
      try{ await this.api("PATCH", `/git/refs/heads/${encodeURIComponent(branch)}`, { sha: cm.sha, force: false }); }
      catch(e){ if (e.status === 422 || e.status === 409) return "retry"; throw e; }
      newHead = cm.sha;
    }
    this.store.set("lastCommit", newHead);
    /* 이번에 반영한 「이 기기에서 고침」 표시는 지운다 (맞추는 동안 새로 고친 것은 남김) */
    const now = Object.assign({}, this.store.get("edited") || {});
    for (const p of Object.keys(now)) if (now[p] <= startedAt) delete now[p];
    this.store.set("edited", now);
    return { down: down.length, up: up.length, delL: delL.length, delR: delR.length, conflicts: kept, stale: stale.map(k => local.get(k).path), big, stamp };
  }
  async backup(stamp, path, buf, side){
    const dot = path.lastIndexOf("."), slash = path.lastIndexOf("/");
    const name = dot > slash ? `${path.slice(0, dot)} (${side})${path.slice(dot)}` : `${path} (${side})`;
    await this.io.write(`${SYNC_BACKUP_DIR}/${stamp}/${name}`, buf);
  }
  async sync(){
    if (this.busy){ this.again = true; return null; }
    this.busy = true;
    try{
      for (let i = 0; i < 3; i++){ const r = await this.once(); if (r !== "retry") return r; }
      throw new Error("다른 기기가 동시에 올리고 있어 다음에 다시 시도합니다");
    } finally { this.busy = false; }
  }
}
if (typeof module !== "undefined" && typeof require === "function" && !globalThis.__WORKLOG_PLUGIN__) module.exports = { GhSync, gitBlobSha, syncSkip, makeSkip, SYNC_BACKUP_DIR };
