/* ---------- Supabase 동기화 (볼트 ↔ 새 웹앱 innovation-kanaan.github.io) ----------
   글 파일(.md 등)만 맞춘다. 사진·PDF 같은 파일은 볼트에만 둔다 (웹앱도 서버에 올리지 않음).
   기준점: 마지막으로 양쪽이 같았던 내용의 md5(sbBase). 그때와 비교해 바뀐 쪽을 따른다.
   양쪽 다 바뀐 파일은 더 최근에 고친 쪽을 남기고, 다른 쪽은 「_동기화 충돌/날짜 시각/경로」에 보관한다.
   서버 쪽 목록(sbRemote)은 바뀐 것만 받아(updated_at 커서) 이 기기에 기억해 둔다. */
const SB_TEXT = /\.(md|txt|csv|json|css|js|html?|svg|log|canvas|base)$/i;
const SB_MAX = 3 * 1024 * 1024;
const sbSkip = p => syncSkip(p) || !SB_TEXT.test(p);

/* md5 (UTF-8 글자 → 16진수 32자). 서버의 md5(content)와 같은 값 */
function md5hex(str){
  const b = new TextEncoder().encode(str), n = b.length, words = new Uint32Array((((n + 8) >>> 6) + 1) * 16);
  for (let i = 0; i < n; i++) words[i >> 2] |= b[i] << ((i % 4) * 8);
  words[n >> 2] |= 0x80 << ((n % 4) * 8);
  words[words.length - 2] = (n * 8) >>> 0; words[words.length - 1] = Math.floor(n / 0x20000000);
  const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21], K = [];
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let o = 0; o < words.length; o += 16){
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++){
      let F, g; const r = i >> 4;
      if (r === 0){ F = (B & C) | (~B & D); g = i; }
      else if (r === 1){ F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (r === 2){ F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      const tmp = D; D = C; C = B;
      const x = (A + F + K[i] + words[o + g]) >>> 0, s = S[r * 4 + (i % 4)];
      B = (B + ((x << s) | (x >>> (32 - s)))) >>> 0; A = tmp;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  return [a0, b0, c0, d0].map(v => [0, 8, 16, 24].map(s => ((v >>> s) & 255).toString(16).padStart(2, "0")).join("")).join("");
}

class SbSync {
  /* o.http(method, url, body, headers) → { status, json }  (네트워크 오류면 throw)
     o.io: list() → [{path, mtime, size}], read(path) → ArrayBuffer, write(path, buf), remove(path)
     o.store: get(key), set(key, value)  (기기마다 따로: 연결 코드·기준점)
     o.cfg(): { url, key }   o.confirm(text) → Promise<boolean>   o.now() → Date */
  constructor(o){ Object.assign(this, o); if (!this.now) this.now = () => new Date(); }
  err(msg, status, auth){ const e = new Error(msg); e.status = status; e.auth = !!auth; return e; }
  async token(force){
    const c = this.cfg(); let s = this.store.get("sbSess") || {};
    if (!force && s.access && s.exp > Date.now() + 60000) return s.access;
    if (!s.refresh) throw this.err("연결 코드를 넣어 주세요", 401, true);
    const r = await this.http("POST", `${c.url}/auth/v1/token?grant_type=refresh_token`, { refresh_token: s.refresh }, { apikey: c.key });
    if (r.status !== 200 || !r.json || !r.json.access_token){
      if (r.status >= 400 && r.status < 500){ this.store.set("sbSess", { refresh: null }); throw this.err("연결 코드가 만료됐습니다. 웹앱 메뉴의 「옵시디언 연결 코드」로 새 코드를 받아 넣어 주세요", 401, true); }
      throw this.err(`Supabase ${r.status}`, r.status);
    }
    s = { refresh: r.json.refresh_token, access: r.json.access_token, exp: Date.now() + (r.json.expires_in || 3600) * 1000 };
    this.store.set("sbSess", s);
    return s.access;
  }
  async api(method, path, body, again){
    const c = this.cfg(), tok = await this.token(again);
    const r = await this.http(method, c.url + path, body, { apikey: c.key, Authorization: "Bearer " + tok });
    if (r.status >= 200 && r.status < 300) return r.json;
    if (r.status === 401 && !again) return this.api(method, path, body, true);
    throw this.err(`Supabase ${r.status}: ${(r.json && (r.json.message || r.json.msg)) || ""}`, r.status);
  }
  /* 서버 목록 받기 (바뀐 것만). 처음에는 지워지지 않은 것 전체 */
  async pull(){
    let rem = this.store.get("sbRemote"), since = this.store.get("sbCursor");
    if (!rem || !since){ rem = {}; since = null; }
    let max = since, off = 0;
    const from = since ? new Date(Date.parse(since) - 120000).toISOString() : null;
    for (;;){
      const rows = await this.api("GET", `/rest/v1/files?select=path,sha,updated_at,deleted_at${from ? `&updated_at=gt.${encodeURIComponent(from)}` : "&deleted_at=is.null"}&order=updated_at.asc,path.asc&limit=1000&offset=${off}`);
      for (const r of rows){ rem[nfc(r.path)] = { path: r.path, sha: r.deleted_at ? null : r.sha, at: r.updated_at }; if (!max || r.updated_at > max) max = r.updated_at; }
      if (rows.length < 1000) break;
      off += rows.length;
    }
    this.store.set("sbRemote", rem); this.store.set("sbCursor", max || new Date(0).toISOString());
    return rem;
  }
  async localState(){
    const map = new Map(), big = [], cache = this.store.get("sbHashes") || {}, next = {};
    for (const f of await this.io.list()){
      if (sbSkip(f.path)) continue;
      if (f.size > SB_MAX){ big.push(f.path); continue; }
      const c = cache[f.path];
      let sha;
      if (c && c[0] === f.mtime && c[1] === f.size) sha = c[2];
      else sha = md5hex(new TextDecoder().decode(await this.io.read(f.path)));
      next[f.path] = [f.mtime, f.size, sha];
      map.set(nfc(f.path), { path: f.path, sha, mtime: f.mtime });
    }
    this.store.set("sbHashes", next);
    return { map, big };
  }
  async content(path){
    const rows = await this.api("GET", `/rest/v1/files?select=content,sha&path=eq.${encodeURIComponent(path)}&deleted_at=is.null`);
    if (!rows || !rows[0]) return null;
    return rows[0].content || "";
  }
  async once(){
    const rem = await this.pull();
    const { map: local, big } = await this.localState();
    const base = this.store.get("sbBase") || {};
    const down = [], up = [], delL = [], delR = [], conflict = [];
    for (const key of new Set([...local.keys(), ...Object.keys(rem)])){
      if (sbSkip(key)) continue;
      const L = local.get(key), R = rem[key], l = L ? L.sha : null, r = R ? R.sha : null;
      if (l === r){ if (l) base[key] = l; else delete base[key]; continue; }
      if (big.some(p => nfc(p) === key)) continue;
      if (key in base){
        const b = base[key];
        if (l === b){ (r ? down : delL).push(key); continue; }   // 웹앱 쪽만 바뀜
        if (r === b){ (l ? up : delR).push(key); continue; }     // 옵시디언 쪽만 바뀜
      }
      if (!l){ down.push(key); continue; }                        // 한쪽에만 있음 → 살린다
      if (!r){ up.push(key); continue; }
      conflict.push(key);
    }
    if (delL.length + delR.length > 10){
      const ok = await this.confirm(`Supabase 동기화가 파일 ${delL.length + delR.length}개를 지우려고 합니다.\n` +
        (delL.length ? `볼트에서 지울 파일 ${delL.length}개 (웹앱에서 지워짐): ${delL.slice(0, 5).join(", ")}${delL.length > 5 ? " …" : ""}\n` : "") +
        (delR.length ? `웹앱에서 지울 파일 ${delR.length}개 (볼트에서 지워짐): ${delR.slice(0, 5).join(", ")}${delR.length > 5 ? " …" : ""}\n` : "") +
        `\n[확인] 지우기   [취소] 지우지 않고 양쪽에 다시 살리기`);
      if (!ok){ up.push(...delL); down.push(...delR); delL.length = 0; delR.length = 0; }
    }
    const stamp = stampNow(this.now()), kept = [];
    for (const key of conflict){
      const L = local.get(key), R = rem[key];
      const localWins = L.mtime > Date.parse(R.at || 0);
      if (localWins){ const t = await this.content(R.path); if (t != null) await this.backup(stamp, L.path, new TextEncoder().encode(t).buffer, "웹앱"); up.push(key); }
      else { await this.backup(stamp, L.path, await this.io.read(L.path), "옵시디언"); down.push(key); }
      kept.push({ path: L.path, kept: localWins ? "옵시디언" : "웹앱" });
    }
    let again = false;
    for (const key of down){
      const R = rem[key], L = local.get(key);
      const t = await this.content(R.path);
      if (t == null){ again = true; continue; }
      await this.io.write(L ? L.path : R.path, new TextEncoder().encode(t).buffer);
      base[key] = md5hex(t);
    }
    for (const key of delL){ await this.io.remove(local.get(key).path); delete base[key]; }
    for (const key of up){
      const L = local.get(key), R = rem[key];
      const text = new TextDecoder().decode(await this.io.read(L.path));
      const res = await this.api("POST", "/rest/v1/rpc/put_file", { p_path: R ? R.path : key, p_content: text, p_base: R && R.sha ? R.sha : null });
      if (res && res.conflict){ rem[key] = { path: R ? R.path : key, sha: res.sha, at: new Date().toISOString() }; again = true; continue; }
      rem[key] = { path: R ? R.path : key, sha: res.sha, at: res.updated_at }; base[key] = res.sha;
    }
    for (const key of delR){
      const R = rem[key];
      const res = await this.api("POST", "/rest/v1/rpc/delete_file", { p_path: R.path, p_base: R.sha });
      if (res && res.conflict){ rem[key] = { path: R.path, sha: res.sha, at: new Date().toISOString() }; again = true; continue; }
      rem[key] = { path: R.path, sha: null, at: new Date().toISOString() }; delete base[key];
    }
    this.store.set("sbRemote", rem); this.store.set("sbBase", base);
    const res = { down: down.length, up: up.length, delL: delL.length, delR: delR.length, conflicts: kept, big, stamp };
    return again ? Object.assign(res, { again: true }) : res;
  }
  async backup(stamp, path, buf, side){
    const dot = path.lastIndexOf("."), slash = path.lastIndexOf("/");
    const name = dot > slash ? `${path.slice(0, dot)} (${side})${path.slice(dot)}` : `${path} (${side})`;
    await this.io.write(`${SYNC_BACKUP_DIR}/${stamp}/${name}`, buf);
  }
  async sync(){
    if (this.busy) return null;
    this.busy = true;
    try{
      let r = null;
      for (let i = 0; i < 3; i++){ r = await this.once(); if (!r.again) break; }
      return r;
    } finally { this.busy = false; }
  }
}
if (typeof module !== "undefined" && typeof require === "function" && !globalThis.__WORKLOG_PLUGIN__) module.exports = { SbSync, md5hex, sbSkip };
