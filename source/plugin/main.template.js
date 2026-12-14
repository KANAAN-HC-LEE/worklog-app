/* 업무일지 (worklog) — 옵시디언 플러그인
   업무일지.html 앱을 옵시디언 탭 안(iframe)에서 그대로 실행하고,
   브라우저의 "폴더 연결" 대신 옵시디언 볼트를 직접 읽고 쓰게 한다.
   맥·아이패드·아이폰 공통 (isDesktopOnly: false). */
const { Plugin, ItemView, Platform, TFile, TFolder, Notice, Modal, PluginSettingTab, Setting, requestUrl } = require("obsidian");
globalThis.__WORKLOG_PLUGIN__ = true;

const VIEW_TYPE = "worklog-view";
const APP_HTML = __APP_HTML__;

const domErr = (name, msg) => { const e = new Error(msg || name); e.name = name; return e; };
const baseName = p => p.split("/").pop();
const stripSlash = p => p.replace(/^\/+/, "").replace(/\/+$/, "");
const isHiddenPath = p => p.split("/").some(s => s.startsWith("."));

/* ---------- File System Access API 흉내 (앱 코드는 그대로 둔다) ---------- */
class Bridge {
  constructor(plugin){ this.plugin = plugin; this.app = plugin.app; this.adapter = plugin.app.vault.adapter; }
  async stat(p){ try{ return await this.adapter.stat(p); }catch{ return null; } }
  async ensureFolder(p){
    if (!p) return;
    if (await this.stat(p)) return;
    const parent = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
    await this.ensureFolder(parent);
    if (isHiddenPath(p)) await this.adapter.mkdir(p);
    else { try{ await this.app.vault.createFolder(p); }catch(e){ if (!(await this.stat(p))) await this.adapter.mkdir(p); } }
  }
  async writeText(p, text){
    if (isHiddenPath(p)) { await this.ensureFolder(p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ""); return this.adapter.write(p, text); }
    const f = this.app.vault.getAbstractFileByPath(p);
    if (f instanceof TFile) return this.app.vault.modify(f, text);
    await this.ensureFolder(p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
    try{ await this.app.vault.create(p, text); }
    catch(e){ await this.adapter.write(p, text); }
  }
}
class FileH {
  constructor(br, path){ this.kind = "file"; this.name = baseName(path); this._b = br; this._p = path; }
  async getFile(){
    const b = this._b, p = this._p, st = await b.stat(p);
    return { name: this.name, size: st ? st.size : 0, lastModified: st ? st.mtime : 0,
      text: () => b.adapter.read(p), arrayBuffer: () => b.adapter.readBinary(p) };
  }
  async createWritable(){
    const b = this._b, p = this._p; let buf = "";
    return {
      write: async d => { buf += typeof d === "string" ? d : (d && typeof d.data === "string") ? d.data : new TextDecoder().decode(d); },
      close: async () => { await b.writeText(p, buf); }
    };
  }
  async queryPermission(){ return "granted"; }
  async requestPermission(){ return "granted"; }
}
class DirH {
  constructor(br, path, name){ this.kind = "directory"; this._b = br; this._p = path; this.name = name || baseName(path); }
  _c(n){ return this._p ? this._p + "/" + n : n; }
  async getDirectoryHandle(n, o = {}){
    const p = this._c(n), st = await this._b.stat(p);
    if (st && st.type === "folder") return new DirH(this._b, p);
    if (st) throw domErr("TypeMismatchError");
    if (o.create){ await this._b.ensureFolder(p); return new DirH(this._b, p); }
    throw domErr("NotFoundError", "폴더 없음: " + p);
  }
  async getFileHandle(n, o = {}){
    const p = this._c(n), st = await this._b.stat(p);
    if (st && st.type === "file") return new FileH(this._b, p);
    if (st) throw domErr("TypeMismatchError");
    if (o.create){ await this._b.writeText(p, ""); return new FileH(this._b, p); }
    throw domErr("NotFoundError", "파일 없음: " + p);
  }
  async *entries(){
    let l;
    try{ l = await this._b.adapter.list(this._p || "/"); }catch{ l = await this._b.adapter.list(""); }
    for (const f of l.folders){ const p = stripSlash(f); yield [baseName(p), new DirH(this._b, p)]; }
    for (const f of l.files){ const p = stripSlash(f); yield [baseName(p), new FileH(this._b, p)]; }
  }
  async removeEntry(n, o = {}){
    const p = this._c(n), st = await this._b.stat(p);
    if (!st) throw domErr("NotFoundError");
    if (st.type === "folder") await this._b.adapter.rmdir(p, !!o.recursive);
    else {
      const f = this._b.app.vault.getAbstractFileByPath(p);
      if (f instanceof TFile) await this._b.app.vault.delete(f); else await this._b.adapter.remove(p);
    }
  }
  async queryPermission(){ return "granted"; }
  async requestPermission(){ return "granted"; }
  async isSameEntry(o){ return o && o._p === this._p; }
}

/* ---------- 볼트 정리: 예전 구조 → "0. 메인" ---------- */
const NEW_MAIN = "0. 메인", OLD_MAIN = "0-0. 업무일지", OLD_MEMO = "0-2. 메모 모음";
class ReorgModal extends Modal {
  constructor(app, plan, memoDirs, run){ super(app); this.plan = plan; this.memoDirs = memoDirs; this.run = run; }
  onOpen(){
    const c = this.contentEl;
    c.empty();
    c.createEl("h3", { text: "0. 메인으로 정리하기" });
    c.createEl("p", { text: "옵시디언이 아래 파일·폴더를 옮기고, 이 파일들을 가리키는 링크도 새 경로로 고칩니다. 지우는 것은 없습니다." });
    const ul = c.createEl("ul");
    const lis = this.plan.map(it => ul.createEl("li", { text: `${it.src.path}  →  ${it.dest}` }));
    if (!this.plan.length) c.createEl("p", { text: "옮길 파일은 없습니다 (이미 정리되어 있습니다)." });
    /* 메모 폴더 선택 */
    const box = c.createDiv(); box.style.margin = "12px 0";
    box.createEl("div", { text: `메모도 ${NEW_MAIN}/메모 로 옮기려면 폴더를 고르세요` }).style.fontWeight = "600";
    const sel = box.createEl("select"); sel.style.marginTop = "6px"; sel.style.maxWidth = "100%";
    sel.createEl("option", { text: "메모는 옮기지 않음", value: "" });
    for (const d of this.memoDirs) sel.createEl("option", { text: `${d.path}  (메모 ${d.count}개)`, value: d.path });
    if (!this.memoDirs.length) box.createEl("div", { text: "옮길 수 있는 메모 폴더를 찾지 못했습니다." }).style.opacity = ".7";
    const lk = this.app.vault.getConfig && this.app.vault.getConfig("alwaysUpdateLinks");
    if (lk === false) c.createEl("p", { text: "⚠ 설정 > 파일 및 링크 > 「내부 링크 자동 업데이트」가 꺼져 있습니다. 켜고 실행하면 링크도 함께 고쳐집니다." });
    const log = c.createEl("div"); log.style.cssText = "margin-top:10px;font-size:.9em;white-space:pre-wrap;max-height:220px;overflow:auto";
    const row = c.createDiv(); row.style.display = "flex"; row.style.gap = "8px"; row.style.justifyContent = "flex-end"; row.style.marginTop = "12px";
    const cancel = row.createEl("button", { text: "취소" }); cancel.addEventListener("click", () => this.close());
    const go = row.createEl("button", { text: "정리하기", cls: "mod-cta" });
    let done = false;
    go.addEventListener("click", async () => {
      if (done){ this.close(); return; }
      go.disabled = true; cancel.disabled = true; sel.disabled = true;
      go.setText("정리하는 중…");
      const say = (t, bad) => { const d = log.createEl("div", { text: t }); if (bad) d.style.color = "var(--text-error)"; d.scrollIntoView({ block: "nearest" }); };
      let res;
      try{ res = await this.run(sel.value, say, i => { if (lis[i]) lis[i].style.opacity = ".5"; }); }
      catch(e){ console.error(e); say("오류: " + (e && e.message || e), true); res = { ok: 0, fail: [String(e)] }; }
      say(`\n정리 끝: ${res.ok}개 옮김` + (res.fail.length ? `, 실패 ${res.fail.length}개` : ""), res.fail.length > 0);
      done = true; go.setText("닫기"); go.disabled = false; cancel.remove();
    });
  }
  onClose(){ this.contentEl.empty(); }
}
async function buildReorgPlan(app){
  const v = app.vault, get = p => v.getAbstractFileByPath(p);
  const under = (f, root) => f.path === root || f.path.startsWith(root + "/");
  const files = v.getFiles();
  const folders = v.getAllLoadedFiles().filter(f => f instanceof TFolder);
  const plan = [];
  const add = (src, dest) => { if (src && src.path !== dest && !get(dest) && !plan.some(p => p.src === src)) plan.push({ src, dest }); };
  add(get(OLD_MAIN + "/- 0 업무일지.md"), NEW_MAIN + "/- 0 업무일지.md");
  add(get(OLD_MAIN + "/업무일지 구성품"), NEW_MAIN + "/업무일지 구성품");
  add(folders.find(f => f.name === "식수인원" && under(f, OLD_MAIN)), NEW_MAIN + "/식수인원");
  for (const [name, sub] of [["생일 목록.md", "달력"], ["휴일 목록.md", "달력"], ["개인 일정.md", "달력"], ["HTML 목록.md", "자료"], ["앱 설정.md", "설정"]])
    add(files.find(f => f.name === name && under(f, OLD_MAIN)), `${NEW_MAIN}/${sub}/${name}`);
  const pdf = folders.find(f => f.parent && f.parent.isRoot() && f.name.toLowerCase() === "pdf");
  add(pdf, NEW_MAIN + "/자료/pdf");
  const memoDirs = folders
    .filter(f => /메모/.test(f.name) && !under(f, NEW_MAIN) && f.path.split("/").length <= 2)
    .map(f => ({ path: f.path, count: f.children.filter(k => k instanceof TFile ? /\.md$/i.test(k.name) : true).length }))
    .filter(d => d.count > 0)
    .sort((x, y) => (y.path === OLD_MEMO) - (x.path === OLD_MEMO) || x.path.localeCompare(y.path));
  return { plan, memoDirs };
}
async function ensureFolder(app, p){
  if (!p || app.vault.getAbstractFileByPath(p)) return;
  const parent = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
  await ensureFolder(app, parent);
  try{ await app.vault.createFolder(p); }catch(e){}
}
async function setSetting(app, key, val){
  const f = app.vault.getFiles().find(x => x.name === "앱 설정.md" && x.path.startsWith(NEW_MAIN + "/"));
  if (!(f instanceof TFile)) return;
  const text = await app.vault.read(f);
  const L = text.split(/\r?\n/);
  let done = false;
  for (let i = 0; i < L.length; i++) if (L[i].startsWith(key + ":")){ L[i] = `${key}: ${val}`; done = true; }
  if (!done) L.push(`${key}: ${val}`);
  await app.vault.modify(f, L.join("\n"));
}

__SYNC_JS__
__SBSYNC_JS__
const SB_URL = "https://tidzulhmfcsupzxoxicd.supabase.co", SB_KEY = "sb_publishable_1zNQWX35yKqDx7MU3r3D9Q_ugZFWkI7";

/* ---------- 동기화 화면: 확인 창 · 설정 ---------- */
class AskModal extends Modal {
  constructor(app, text, done){ super(app); this.text = text; this.done = done; this.answered = false; }
  onOpen(){
    const c = this.contentEl; c.empty();
    c.createEl("h3", { text: "깃허브 동기화 확인" });
    c.createEl("div", { text: this.text }).style.whiteSpace = "pre-wrap";
    const row = c.createDiv(); row.style.cssText = "display:flex;gap:8px;justify-content:flex-end;margin-top:14px";
    row.createEl("button", { text: "취소 (지우지 않기)" }).addEventListener("click", () => { this.answered = true; this.done(false); this.close(); });
    row.createEl("button", { text: "지우기", cls: "mod-warning" }).addEventListener("click", () => { this.answered = true; this.done(true); this.close(); });
  }
  onClose(){ if (!this.answered) this.done(false); this.contentEl.empty(); }
}
class SyncSettingTab extends PluginSettingTab {
  constructor(app, plugin){ super(app, plugin); this.plugin = plugin; }
  display(){
    const p = this.plugin, c = this.containerEl, st = p.syncCfg();
    c.empty();
    const sc = p.sbCfg();
    c.createEl("h2", { text: "웹앱(Supabase) 동기화" });
    c.createEl("p", { text: "새 웹앱(innovation-kanaan.github.io)과 볼트의 글 파일을 자동으로 맞춥니다. 옵시디언에서 고친 파일은 몇 초 뒤 웹앱으로, 웹앱에서 고친 파일은 1분 안에 볼트로 옵니다. 양쪽에서 같은 파일을 고쳤으면 더 최근 쪽을 남기고, 다른 쪽은 「" + SYNC_BACKUP_DIR + "」 폴더에 보관합니다. 사진·PDF는 볼트에만 둡니다." });
    c.createEl("p", { text: "연결 코드는 웹앱 메뉴(오른쪽 아래) → 「옵시디언 연결 코드」에서 받습니다. 이 기기에만 저장되고 볼트에는 저장되지 않습니다. 같은 볼트를 iCloud로 여러 기기에서 쓴다면 맥 한 대에서만 켜도 충분합니다." }).style.opacity = ".8";
    new Setting(c).setName("연결 코드").setDesc(sc.sbSess && sc.sbSess.refresh ? "연결됨 (새 코드를 넣으면 바뀝니다)" : "아직 없음").addText(t => { t.inputEl.type = "password"; t.setPlaceholder("웹앱에서 복사한 코드").onChange(v => { v = v.trim(); if (v.length > 8){ p.saveSbCfg({ sbSess: { refresh: v }, lastErr: null }); } }); });
    new Setting(c).setName("이 기기에서 웹앱과 자동 동기화").addToggle(t => t.setValue(!!sc.on).onChange(v => { p.saveSbCfg({ on: v }); if (v) p.syncNow(true); p.paintStatus(); }));
    const sinfo = new Setting(c).setName("상태").setDesc(p.sbStatusText());
    sinfo.addButton(b => b.setButtonText("지금 동기화").setCta().onClick(async () => { await p.syncNow(true); sinfo.setDesc(p.sbStatusText()); }));
    new Setting(c).setName("기준점 지우기").setDesc("처음 연결한 것처럼 볼트와 웹앱 전체를 다시 비교합니다. 다른 파일은 더 최근 쪽을 남깁니다.").addButton(b => b.setButtonText("다시 비교").onClick(() => { p.saveSbCfg({ sbBase: null, sbRemote: null, sbCursor: null, sbHashes: null }); new Notice("다음 동기화 때 전체를 다시 비교합니다"); }));
    c.createEl("h2", { text: "깃허브 동기화" });
    c.createEl("p", { text: "켜 두면 옵시디언에서 고친 파일이 몇 초 뒤 깃허브로 올라가고, 다른 기기에서 고친 파일은 1분 안에(옵시디언을 다시 열면 바로) 내려옵니다. 양쪽에서 같은 파일을 고쳤으면 더 최근 쪽을 남기고, 다른 쪽은 「" + SYNC_BACKUP_DIR + "」 폴더에 보관합니다." });
    c.createEl("p", { text: "토큰은 이 기기에만 저장됩니다. 볼트 파일이나 깃허브에는 저장되지 않습니다. 개인 저장소(obsidian-main)는 iCloud 밖의 볼트에서 기기마다 켜 두면 가장 빠릅니다." }).style.opacity = ".8";
    const mine = (st.repo || "") === "obsidian-main" && (st.folder || "") === NEW_MAIN;
    new Setting(c).setName("개인 저장소로 맞추기").setDesc(mine ? "지금: obsidian-main · 「" + NEW_MAIN + "」 폴더만 · PDF·HTML 포함" : "obsidian-main 저장소와 「" + NEW_MAIN + "」 폴더만 맞추도록 한 번에 바꿉니다 (토큰은 그대로).")
      .addButton(b => b.setButtonText(mine ? "설정됨" : "바꾸기").setCta().setDisabled(mine).onClick(() => { p.saveSyncCfg({ owner: "KANAAN-HC-LEE", repo: "obsidian-main", folder: NEW_MAIN, docs: true }); new Notice("개인 저장소(obsidian-main · " + NEW_MAIN + ")로 바꿨습니다"); this.display(); }));
    new Setting(c).setName("깃허브 계정").addText(t => t.setPlaceholder("KANAAN-HC-LEE").setValue(st.owner || "").onChange(v => p.saveSyncCfg({ owner: v.trim() })));
    new Setting(c).setName("저장소").setDesc("비공개 저장소 이름 (비워 두면 예전 웹앱 저장소 worklog-data)").addText(t => t.setPlaceholder("worklog-data").setValue(st.repo || "").onChange(v => p.saveSyncCfg({ repo: v.trim() })));
    new Setting(c).setName("동기화할 폴더").setDesc("이 폴더 아래만 맞춥니다. 비워 두면 볼트 전체 (예전 방식).").addText(t => t.setPlaceholder("볼트 전체").setValue(st.folder || "").onChange(v => p.saveSyncCfg({ folder: v.trim().replace(/^\/+|\/+$/g, "") })));
    new Setting(c).setName("PDF·HTML도 올리기").setDesc("개인 저장소에서는 켜 두면 다른 기기 볼트에서도 PDF·HTML을 볼 수 있습니다.").addToggle(t => t.setValue(!!st.docs).onChange(v => p.saveSyncCfg({ docs: v })));
    new Setting(c).setName("토큰").setDesc("웹앱 로그인에 쓰는 것과 같은 토큰 (github_pat_…)").addText(t => { t.inputEl.type = "password"; t.setPlaceholder("github_pat_…").setValue(st.token || "").onChange(v => p.saveSyncCfg({ token: v.trim() })); });
    new Setting(c).setName("이 기기에서 자동 동기화").addToggle(t => t.setValue(!!st.on).onChange(v => { p.saveSyncCfg({ on: v }); if (v) p.syncNow(true); p.paintStatus(); }));
    const info = new Setting(c).setName("상태").setDesc(p.statusText());
    info.addButton(b => b.setButtonText("지금 동기화").setCta().onClick(async () => { await p.syncNow(true); info.setDesc(p.statusText()); }));
    new Setting(c).setName("기준점 지우기").setDesc("처음 연결한 것처럼 볼트와 깃허브 전체를 다시 비교합니다. 다른 파일은 더 최근 쪽을 남깁니다.").addButton(b => b.setButtonText("다시 비교").onClick(() => { p.saveSyncCfg({ lastCommit: null, hashes: null }); new Notice("다음 동기화 때 전체를 다시 비교합니다"); }));
  }
}

class WorklogView extends ItemView {
  getViewType(){ return VIEW_TYPE; }
  getDisplayText(){ return "업무일지"; }
  getIcon(){ return "calendar-check"; }
  async onOpen(){
    const c = this.contentEl;
    c.empty();
    c.addClass("worklog-host");
    c.style.padding = "0"; c.style.overflow = "hidden"; c.style.display = "flex"; c.style.flexDirection = "column";
    this.frame = c.createEl("iframe", { cls: "worklog-frame" });
    this.frame.style.cssText = "flex:1 1 auto;width:100%;height:100%;min-height:0;border:0;display:block;background:#1b1b1d";
    this.frame.setAttr("srcdoc", APP_HTML);
  }
  async onClose(){ if (this.frame){ this.frame.remove(); this.frame = null; } }
  reload(){ if (this.frame) this.frame.setAttr("srcdoc", APP_HTML); }
  refresh(){ try{ const w = this.frame && this.frame.contentWindow; if (w && w.__worklogRefresh) w.__worklogRefresh(); }catch{} }
  refreshFiles(){ try{ const w = this.frame && this.frame.contentWindow; if (w && w.__worklogRefresh) w.__worklogRefresh({ files: true }); }catch{} }
}

module.exports = class WorklogPlugin extends Plugin {
  /* 「자료 색인.md」: 볼트 pdf·html 폴더의 파일 목록. 깃허브로 가서 아이패드·아이폰 웹앱이 이 목록을 보여 주고
     누르면 옵시디언에서 연다 (PDF·HTML 파일 자체는 깃허브에 올리지 않음). 맥(데스크톱)에서만 만든다 */
  async writeJaryoIndex(){
    if (!Platform.isDesktopApp) return;
    try{
      const n = s => String(s).normalize("NFC"), base = NEW_MAIN + "/자료/";
      const pick = (dir, re) => this.app.vault.getFiles().map(f => n(f.path)).filter(p => p.startsWith(base + dir + "/") && re.test(p)).sort((a, b) => a.localeCompare(b, "ko"));
      const line = p => `- ${p.split("/").pop().replace(/\.[^.]+$/, "")} | ${p}`;
      const pdf = pick("pdf", /\.pdf$/i), html = pick("html", /\.html?$/i);
      const text = `%% 옵시디언 업무일지 플러그인이 자동으로 만드는 목록입니다. 고치지 마세요. %%\n\n## pdf\n${pdf.map(line).join("\n")}\n\n## html\n${html.map(line).join("\n")}\n`;
      const path = base + "자료 색인.md", a = this.app.vault.adapter;
      if (!(await a.exists(NEW_MAIN + "/자료"))) return;
      if ((await a.exists(path)) && (await a.read(path)) === text) return;
      await a.write(path, text);
    }catch(e){ console.warn("자료 색인", e); }
  }
  async onload(){
    const br = new Bridge(this);
    const app = this.app;
    window.__worklogHost = {
      root: new DirH(br, "", app.vault.getName()),
      vaultName: app.vault.getName(),
      isMobile: Platform.isMobile,
      openLink: t => { if (t) app.workspace.openLinkText(String(t).replace(/\.md$/i, ""), "", "tab"); },
      openFile: async p => {
        /* 맥 Finder로 넣은 파일은 이름이 다른 유니코드 형태(NFD)일 수 있어 같은 글자로 비교해 찾는다 */
        const n = s => String(s).normalize("NFC");
        let f = app.vault.getAbstractFileByPath(p);
        if (!(f instanceof TFile)) f = app.vault.getFiles().find(x => n(x.path) === n(p));
        if (f instanceof TFile) await app.workspace.getLeaf("tab").openFile(f);
        else new Notice("파일을 찾지 못했습니다: " + p);
      },
      reorganize: () => this.reorganize(),
      readAbs: Platform.isDesktopApp ? async p => {
        if (p.startsWith("~/")) p = require("os").homedir() + p.slice(1);
        const b = await require("fs").promises.readFile(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      } : null,
    };
    this.registerView(VIEW_TYPE, leaf => new WorklogView(leaf));
    this.addRibbonIcon("calendar-check", "업무일지 열기", () => this.activate());
    this.addCommand({ id: "open", name: "업무일지 열기", callback: () => this.activate() });
    this.addCommand({ id: "reorganize", name: "0. 메인 폴더로 정리하기", callback: () => this.reorganize() });
    /* 다른 기기에서 동기화된 변경 반영 (잠깐 모았다가 한 번만) */
    let t = null;
    /* 자료 탭: 볼트에 PDF·HTML이 생기거나 지워지면 자동 목록을 다시 읽는다 */
    let tf = null;
    const pingFiles = () => { clearTimeout(tf); tf = setTimeout(() => { app.workspace.getLeavesOfType(VIEW_TYPE).forEach(l => l.view && l.view.refreshFiles && l.view.refreshFiles()); this.writeJaryoIndex(); }, 2000); };
    const ping = f => {
      if (f && /\.(pdf|html?)$/i.test(f.path)) return pingFiles();
      if (!f || !/\.md$/i.test(f.path)) return;
      clearTimeout(t);
      t = setTimeout(() => app.workspace.getLeavesOfType(VIEW_TYPE).forEach(l => l.view && l.view.refresh && l.view.refresh()), 1500);
    };
    this.registerEvent(app.vault.on("modify", ping));
    this.registerEvent(app.vault.on("create", ping));
    this.registerEvent(app.vault.on("delete", ping));
    this.registerEvent(app.vault.on("rename", f => ping(f)));
    /* 1.6.0: 볼트가 원본. 웹앱(Supabase) 자동 동기화는 한 번 꺼 둔다 (설정에서 다시 켤 수 있음) */
    { const c = this.sbCfg(); if (!c.v160){ if (c.on) new Notice("업무일지 1.6.0: 볼트가 원본이 되도록 웹앱(Supabase) 자동 동기화를 껐습니다. 필요하면 설정에서 다시 켤 수 있습니다.", 12000); this.saveSbCfg({ on: false, v160: true }); } }
    this.setupSync();
  }
  onunload(){ delete window.__worklogHost; }

  /* ---------- 깃허브 동기화 ---------- */
  syncKey(){ return "worklog-sync:" + this.app.vault.getName(); }
  syncCfg(){ try{ return JSON.parse(window.localStorage.getItem(this.syncKey()) || "{}"); }catch{ return {}; } }
  saveSyncCfg(patch){
    const old = this.syncCfg(), c = Object.assign({}, old, patch);
    /* 저장소·폴더·PDF 설정이 바뀌면 기준점을 버리고 처음처럼 비교한다 (다른 저장소의 커밋을 기준으로 지우는 일이 없도록) */
    const tgt = x => [x.owner || "", x.repo || "", x.folder || "", !!x.docs].join("|");
    if (tgt(old) !== tgt(c)){ c.lastCommit = null; c.hashes = null; c.lastErr = null; } try{ window.localStorage.setItem(this.syncKey(), JSON.stringify(c)); }catch(e){ console.warn(e); } return c; }
  setupSync(){
    const app = this.app;
    this.selfWrite = new Map();
    this.sync = new GhSync({
      cfg: () => { const c = this.syncCfg(); return { owner: c.owner || "KANAAN-HC-LEE", repo: c.repo || "worklog-data", branch: "main", token: c.token, folder: c.folder || "", docs: !!c.docs }; },
      store: { get: k => this.syncCfg()[k], set: (k, v) => this.saveSyncCfg({ [k]: v }) },
      http: async (method, url, body) => {
        const tok = this.syncCfg().token;
        const r = await requestUrl({ url: method === "GET" ? url + (url.includes("?") ? "&" : "?") + "_=" + Date.now() : url, method, throw: false,
          headers: Object.assign({ Authorization: "Bearer " + tok, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }, body ? { "Content-Type": "application/json" } : {}),
          body: body ? JSON.stringify(body) : undefined });
        let json = null; try{ json = r.json; }catch{}
        return { status: r.status, json };
      },
      io: this.io = {
        list: async () => app.vault.getFiles().map(f => ({ path: f.path, mtime: f.stat.mtime, size: f.stat.size })),
        read: p => app.vault.adapter.readBinary(p),
        write: async (p, buf) => {
          this.selfWrite.set(p, Date.now());
          const f = app.vault.getAbstractFileByPath(p);
          if (f instanceof TFile) await app.vault.modifyBinary(f, buf);
          else { if (p.includes("/")) await ensureFolder(app, p.slice(0, p.lastIndexOf("/"))); await app.vault.createBinary(p, buf); }
        },
        remove: async p => { this.selfWrite.set(p, Date.now()); const f = app.vault.getAbstractFileByPath(p); if (f instanceof TFile) await app.vault.trash(f, false); },
      },
      confirm: text => new Promise(res => new AskModal(app, text, res).open()),
    });
    this.sbEngine = new SbSync({
      cfg: () => ({ url: SB_URL, key: SB_KEY }),
      store: { get: k => this.sbCfg()[k], set: (k, v) => this.saveSbCfg({ [k]: v }) },
      http: async (method, url, body, headers) => {
        const r = await requestUrl({ url, method, throw: false, headers: Object.assign({}, headers, body ? { "Content-Type": "application/json" } : {}), body: body ? JSON.stringify(body) : undefined });
        let json = null; try{ json = r.json; }catch{}
        return { status: r.status, json };
      },
      io: this.io,
      confirm: text => new Promise(res => new AskModal(app, text, res).open()),
    });
    this.addSettingTab(new SyncSettingTab(app, this));
    this.statusEl = this.addStatusBarItem();
    this.statusEl.addClass("worklog-sync-status");
    this.statusEl.addEventListener("click", () => this.syncNow(true));
    this.addRibbonIcon("refresh-cw", "업무일지 동기화", () => this.syncNow(true));
    this.addCommand({ id: "sync-now", name: "웹앱·깃허브와 지금 동기화", callback: () => this.syncNow(true) });
    let t = null;
    const changed = f => {
      if (!f) return;
      const gh = !this.sync.skip(f.path), sb = !sbSkip(f.path);
      if (!gh && !sb) return;
      const w = this.selfWrite.get(f.path);
      if (w && Date.now() - w < 4000) return;
      if (gh) this.saveSyncCfg({ dirty: true }); if (sb) this.saveSbCfg({ dirty: true }); this.paintStatus();
      clearTimeout(t); t = setTimeout(() => this.syncNow(false), 5000);
    };
    for (const ev of ["modify", "create", "delete"]) this.registerEvent(app.vault.on(ev, changed));
    this.registerEvent(app.vault.on("rename", (f, old) => { changed(f); changed({ path: old }); }));
    this.registerInterval(window.setInterval(() => this.syncNow(false), 60000));
    this.registerDomEvent(window, "online", () => this.syncNow(false));
    this.registerDomEvent(document, "visibilitychange", () => { if (document.visibilityState === "visible") this.syncNow(false); });
    app.workspace.onLayoutReady(() => { setTimeout(() => this.writeJaryoIndex(), 1500); setTimeout(() => this.syncNow(false), 3000); });
    this.paintStatus();
  }
  statusText(){
    const c = this.syncCfg();
    if (!c.on) return "꺼짐 (설정 > 업무일지에서 켜기)";
    if (!c.token) return "토큰이 없습니다";
    const at = c.lastAt ? new Date(c.lastAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" }) : "아직 없음";
    if (this.syncing) return "맞추는 중…";
    if (c.lastErr) return (c.offline ? "오프라인" : "오류: " + c.lastErr) + (c.dirty ? " · 아직 올리지 못한 변경 있음" : "") + ` · 마지막 성공 ${at}`;
    return (c.dirty ? "올릴 변경 있음" : "동기화됨") + ` · ${at}`;
  }
  sbKey(){ return "worklog-sb:" + this.app.vault.getName(); }
  sbCfg(){ try{ return JSON.parse(window.localStorage.getItem(this.sbKey()) || "{}"); }catch{ return {}; } }
  saveSbCfg(patch){ const c = Object.assign(this.sbCfg(), patch); try{ window.localStorage.setItem(this.sbKey(), JSON.stringify(c)); }catch(e){ console.warn(e); } return c; }
  sbStatusText(){
    const c = this.sbCfg();
    if (!c.on) return "꺼짐 (설정 > 업무일지에서 켜기)";
    if (!(c.sbSess && c.sbSess.refresh)) return "연결 코드가 없습니다";
    const at = c.lastAt ? new Date(c.lastAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" }) : "아직 없음";
    if (this.sbSyncing) return "맞추는 중…";
    if (c.lastErr) return (c.offline ? "오프라인" : "오류: " + c.lastErr) + (c.dirty ? " · 아직 올리지 못한 변경 있음" : "") + ` · 마지막 성공 ${at}`;
    return (c.dirty ? "올릴 변경 있음" : "동기화됨") + ` · ${at}`;
  }
  paintStatus(){
    if (!this.statusEl) return;
    const c = this.syncCfg(), s = this.sbCfg(), parts = [], tips = [];
    if (s.on){ parts.push(`웹앱 ${this.sbSyncing ? "⟳" : s.lastErr ? "⚠" : s.dirty ? "•" : "✓"} ${this.sbStatusText().split(" · ")[0]}`); tips.push("웹앱 동기화: " + this.sbStatusText()); }
    if (c.on){ parts.push(`깃허브 ${this.syncing ? "⟳" : c.lastErr ? "⚠" : c.dirty ? "•" : "✓"} ${this.statusText().split(" · ")[0]}`); tips.push("깃허브 동기화: " + this.statusText()); }
    this.statusEl.setText(parts.length ? parts.join("  ") : "동기화 ⏸ 꺼짐");
    this.statusEl.setAttr("title", (tips.join("\n") || "동기화가 꺼져 있습니다") + " (누르면 지금 동기화)");
    this.statusEl.style.color = (c.on && c.lastErr) || (s.on && s.lastErr) ? "var(--text-error)" : "";
  }
  async syncNow(loud){
    const s = this.sbCfg(), c = this.syncCfg();
    if (loud && !s.on && !c.on){ new Notice("동기화가 꺼져 있습니다. 설정 > 업무일지에서 켜 주세요"); return; }
    if (s.on) await this.sbSyncNow(loud);
    if (c.on) await this.ghSyncNow(loud && !s.on);
  }
  async sbSyncNow(loud){
    const c = this.sbCfg();
    if (!(c.sbSess && c.sbSess.refresh)){ if (loud) new Notice("설정 > 업무일지에 웹앱의 「옵시디언 연결 코드」를 넣어 주세요"); return; }
    if (this.sbSyncing){ this.sbAgain = true; return; }
    this.sbSyncing = true; this.paintStatus();
    const wasDirty = c.dirty; this.saveSbCfg({ dirty: false });
    try{
      const r = await this.sbEngine.sync();
      this.saveSbCfg({ lastAt: Date.now(), lastErr: null, offline: false });
      if (r && r.conflicts.length) new Notice(`웹앱 동기화: 양쪽에서 고친 파일 ${r.conflicts.length}개\n` + r.conflicts.slice(0, 5).map(x => `· ${x.path} → ${x.kept} 쪽을 남김`).join("\n") + `\n다른 쪽은 「${SYNC_BACKUP_DIR}/${r.stamp}」에 보관했습니다.`, 15000);
      if (r && r.big.length) new Notice(`3MB가 넘는 글 파일 ${r.big.length}개는 웹앱에 올리지 않았습니다: ${r.big.slice(0, 3).join(", ")}`, 10000);
      if (loud) new Notice(r ? `웹앱 동기화 완료 · 올림 ${r.up + r.delR} · 받음 ${r.down + r.delL}` : "웹앱 동기화 완료", 4000);
    }catch(e){
      console.warn("웹앱 동기화 실패", e);
      const offline = !e.status, msg = e.message || String(e);
      this.saveSbCfg({ lastErr: msg, offline, dirty: !!(wasDirty || this.sbCfg().dirty) });
      if (loud || e.auth || (!this.sbWarned && this.sbCfg().dirty)){ new Notice(offline ? "인터넷 연결이 없어 웹앱에 올리지 못했습니다. 연결되면 자동으로 올립니다." : "웹앱 동기화 오류: " + msg, 8000); this.sbWarned = true; }
    }finally{
      this.sbSyncing = false; this.paintStatus();
      if (!this.sbCfg().lastErr) this.sbWarned = false;
      if (this.sbAgain){ this.sbAgain = false; setTimeout(() => this.sbSyncNow(false), 500); }
    }
  }
  async ghSyncNow(loud){
    const c = this.syncCfg();
    if (!c.on || !c.token){ if (loud) new Notice(c.on ? "설정 > 업무일지에서 깃허브 토큰을 넣어 주세요" : "깃허브 동기화가 꺼져 있습니다. 설정 > 업무일지에서 켜 주세요"); return; }
    if (this.syncing){ this.syncAgain = true; return; }
    this.syncing = true; this.paintStatus();
    const wasDirty = c.dirty; this.saveSyncCfg({ dirty: false });
    try{
      const r = await this.sync.sync();
      this.saveSyncCfg({ lastAt: Date.now(), lastErr: null, offline: false });
      if (r && r.conflicts.length) new Notice(`깃허브 동기화: 양쪽에서 고친 파일 ${r.conflicts.length}개\n` + r.conflicts.slice(0, 5).map(x => `· ${x.path} → ${x.kept} 쪽을 남김`).join("\n") + `\n다른 쪽은 「${SYNC_BACKUP_DIR}/${r.stamp}」에 보관했습니다.`, 15000);
      if (r && r.big.length) new Notice(`50MB가 넘는 파일 ${r.big.length}개는 깃허브에 올리지 않았습니다: ${r.big.slice(0, 3).join(", ")}`, 10000);
      if (loud) new Notice(r ? `깃허브 동기화 완료 · 올림 ${r.up + r.delR} · 받음 ${r.down + r.delL}` : "깃허브 동기화 완료", 4000);
    }catch(e){
      console.warn("깃허브 동기화 실패", e);
      const offline = !e.status, msg = e.status === 401 ? "토큰이 맞지 않거나 만료됐습니다" : e.status === 404 || e.status === 403 ? "저장소를 찾지 못했거나 권한이 없습니다 (계정·저장소 이름, 토큰의 저장소 권한 확인)" : (e.message || String(e));
      this.saveSyncCfg({ lastErr: msg, offline, dirty: !!(wasDirty || this.syncCfg().dirty) });
      const now = this.syncCfg();
      if (loud || (!this.warned && now.dirty)){ new Notice(offline ? "인터넷 연결이 없어 깃허브에 올리지 못했습니다. 연결되면 자동으로 올립니다." : "깃허브 동기화 오류: " + msg, 8000); this.warned = true; }
    }finally{
      this.syncing = false; this.paintStatus();
      if (!this.syncCfg().lastErr) this.warned = false;
      if (this.syncAgain){ this.syncAgain = false; setTimeout(() => this.ghSyncNow(false), 500); }
    }
  }
  async reorganize(){
    const app = this.app;
    const { plan, memoDirs } = await buildReorgPlan(app);
    const move = async (src, dest) => {
      try{ await app.fileManager.renameFile(src, dest); }
      catch(e){ console.warn("renameFile 실패, vault.rename 으로 재시도", e); await app.vault.rename(src, dest); }
    };
    new ReorgModal(app, plan, memoDirs, async (memoPath, say, mark) => {
      const steps = plan.map((p, i) => ({ ...p, i }));
      const memoRoot = memoPath ? app.vault.getAbstractFileByPath(memoPath) : null;
      if (memoRoot instanceof TFolder) for (const k of memoRoot.children.slice()) steps.push({ src: k, dest: `${NEW_MAIN}/메모/${k.name}` });
      let ok = 0; const fail = [];
      await ensureFolder(app, NEW_MAIN);
      for (const st of steps){
        const name = st.src.path;
        try{
          if (app.vault.getAbstractFileByPath(st.dest)){ fail.push(st.dest); say(`건너뜀 (이미 있음): ${st.dest}`, true); continue; }
          await ensureFolder(app, st.dest.slice(0, st.dest.lastIndexOf("/")));
          await move(st.src, st.dest);
          if (!app.vault.getAbstractFileByPath(st.dest)) throw new Error("옮긴 뒤에도 새 위치에서 보이지 않습니다");
          ok++; if (st.i != null) mark(st.i);
          say(`✓ ${name} → ${st.dest}`);
        }catch(e){ console.error(e); fail.push(name); say(`✗ ${name}: ${e && e.message || e}`, true); }
      }
      await ensureFolder(app, NEW_MAIN + "/메모");
      try{ if (memoRoot || ok) await setSetting(app, "메모 폴더", NEW_MAIN + "/메모"); }catch(e){ say("앱 설정 기록 실패: " + e.message, true); }
      if (fail.length) console.warn("업무일지 정리 실패", fail);
      new Notice(`정리 끝: ${ok}개 옮김` + (fail.length ? ` · 실패 ${fail.length}개` : ""), 8000);
      setTimeout(() => app.workspace.getLeavesOfType(VIEW_TYPE).forEach(l => l.view && l.view.reload && l.view.reload()), 800);
      return { ok, fail };
    }).open();
  }
  async activate(){
    const ws = this.app.workspace;
    let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf){ leaf = ws.getLeaf("tab"); await leaf.setViewState({ type: VIEW_TYPE, active: true }); }
    ws.revealLeaf(leaf);
  }
};
