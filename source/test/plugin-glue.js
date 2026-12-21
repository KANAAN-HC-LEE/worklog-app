// 플러그인 연결부 시험: 가짜 obsidian 모듈로 main.js 를 띄워 설정 → 동기화 → 오프라인 표시까지
const Module = require("module"), fs = require("fs"), path = require("path");
const MockGH = require("./mockgh");
let fails = 0; const check = (ok, msg) => { console.log((ok ? "✓ " : "✗ ") + msg); if (!ok) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const gh = new MockGH(); gh.seed({ "0. 메인/- 0 업무일지.md": "업무일지\n", "0. 메인/메모/가.md": "가\n", "README.md": "# obsidian-main\n" });
let sbCalls = 0;
let offline = false; const notices = [];
class TFile { constructor(p, buf, mtime){ this.path = p; this.name = p.split("/").pop(); this.buf = buf; this.stat = { mtime, size: buf.byteLength }; } }
class TFolder { constructor(p){ this.path = p; this.children = []; } isRoot(){ return !this.path; } }
const handlers = {}; let clock = Date.now();
const files = new Map(), folders = new Set([""]);
const enc = s => new TextEncoder().encode(s).buffer, dec = b => new TextDecoder().decode(b);
const fire = (ev, ...a) => (handlers[ev] || []).forEach(h => h(...a));
const vault = {
  getName: () => "IOS", getFiles: () => [...files.values()],
  getAbstractFileByPath: p => files.get(p) || (folders.has(p) ? new TFolder(p) : null),
  getAllLoadedFiles: () => [...files.values()],
  adapter: { readBinary: async p => files.get(p).buf, read: async p => dec(files.get(p).buf),
    exists: async p => files.has(p) || folders.has(p) || [...files.keys()].some(k => k.startsWith(p + "/")),
    write: async (p, t) => { const had = files.has(p); files.set(p, new TFile(p, enc(t), ++clock)); fire(had ? "modify" : "create", files.get(p)); } },
  modifyBinary: async (f, buf) => { files.set(f.path, new TFile(f.path, buf, ++clock)); fire("modify", files.get(f.path)); },
  createBinary: async (p, buf) => { files.set(p, new TFile(p, buf, ++clock)); fire("create", files.get(p)); },
  createFolder: async p => { folders.add(p); },
  trash: async f => { files.delete(f.path); fire("delete", f); },
  on: (ev, h) => { (handlers[ev] = handlers[ev] || []).push(h); return {}; },
};
const wsH = {};
/* 사람이 편집기에서 고침 (editor-change) · 바깥(아이클라우드 등)에서 바뀜 (modify만) */
const userEdit = (p, t) => { files.set(p, new TFile(p, enc(t), ++clock)); (wsH["editor-change"] || []).forEach(h => h({}, { file: files.get(p) })); fire("modify", files.get(p)); };
const outsideEdit = (p, t) => { files.set(p, new TFile(p, enc(t), ++clock)); fire("modify", files.get(p)); };
for (const [p, t] of Object.entries(gh.headFiles())) if (p !== "README.md") files.set(p, new TFile(p, enc(t), clock));
const obsidian = {
  Plugin: class { constructor(app){ this.app = app; } registerView(){} addRibbonIcon(){} addCommand(){} registerEvent(){} addSettingTab(t){ this.tab = t; }
    addStatusBarItem(){ const el = { text: "", addClass(){}, addEventListener(){}, setText(t){ this.text = t; }, setAttr(){}, style: {} }; this.sb = el; return el; }
    registerInterval(){} registerDomEvent(){} },
  ItemView: class {}, Modal: class { constructor(app){ this.app = app; this.contentEl = {}; } open(){} close(){} },
  Notice: class { constructor(t){ notices.push(t); } },
  PluginSettingTab: class { constructor(app, p){ this.app = app; } }, Setting: class {},
  Platform: { isMobile: false, isDesktopApp: true }, TFile, TFolder,
  requestUrl: async ({ url, method, body, headers }) => {
    if (offline) throw new Error("net::ERR_INTERNET_DISCONNECTED");
    if (/supabase/.test(url)){ sbCalls++; return { status: 500, json: null }; }
    if (!url.startsWith("https://api.github.com/repos/KANAAN-HC-LEE/obsidian-main/")) return { status: 404, json: { message: "wrong repo " + url } };
    if (!/^Bearer github_pat_/.test(headers.Authorization)) return { status: 401, json: { message: "Bad credentials" } };
    const r = gh.handle(method, url, body ? JSON.parse(body) : null); return { status: r.status, json: JSON.parse(r.body) };
  },
};
global.window = { localStorage: (() => { const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } }; })(), setInterval: () => 0, setTimeout };
global.document = { visibilityState: "visible", hasFocus: () => true };
const origLoad = Module._load;
Module._load = function(req, ...a){ return req === "obsidian" ? obsidian : origLoad.call(this, req, ...a); };
const Plug = require(path.join(__dirname, "../plugin/dist/main.js"));
// 예전 설정이 남아 있던 기기 (worklog-data · 웹앱 연결 코드)
window.localStorage.setItem("worklog-sync:IOS", JSON.stringify({ owner: "KANAAN-HC-LEE", repo: "worklog-data", lastCommit: "old" }));
window.localStorage.setItem("worklog-sb:IOS", JSON.stringify({ on: true, sbSess: { refresh: "비밀" } }));
files.set("카라비너 셋팅.md", new TFile("카라비너 셋팅.md", enc("밖\n"), clock));
(async () => {
  const app = { vault, workspace: { getLeavesOfType: () => [], onLayoutReady: f => f(), on: (ev, h) => { (wsH[ev] = wsH[ev] || []).push(h); return {}; }, getActiveFile: () => null }, fileManager: {} };
  const p = new Plug(app); await p.onload();
  check(/꺼짐/.test(p.sb.text), "처음엔 꺼짐 표시: " + p.sb.text);
  { const c = p.syncCfg(); check(c.repo === "obsidian-main" && c.folder === "0. 메인" && c.docs && !c.lastCommit, "예전 설정은 개인 저장소로 바뀌고 기준점은 처음부터: " + JSON.stringify(c)); }
  check(window.localStorage.getItem("worklog-sb:IOS") === null, "예전 웹앱 연결 코드는 기기에서 지움");
  await p.syncNow(true);
  check(notices.some(n => /꺼져 있습니다/.test(n)), "꺼진 상태에서 누르면 켜는 곳 안내");
  p.saveSyncCfg({ on: true, token: "wrong" });
  await p.syncNow(true);
  check(/토큰이 맞지 않거나/.test(p.statusText()) && /⚠/.test(p.sb.text), "토큰이 틀리면 오류 표시: " + p.statusText());
  p.saveSyncCfg({ token: "github_pat_TEST" });
  await p.syncNow(true);
  check(/^동기화됨/.test(p.statusText()) && /✓/.test(p.sb.text), "맞추고 나면 동기화됨: " + p.sb.text);
  check(!JSON.stringify(gh.headFiles()).includes("github_pat_TEST"), "토큰은 깃허브에 올라가지 않음");
  // 옵시디언에서 고침 → 5초 뒤 자동으로 올라감
  userEdit("0. 메인/메모/가.md", "가\n옵시디언에서 고침\n");
  check(/올릴 변경 있음/.test(p.statusText()), "고치자마자 「올릴 변경 있음」");
  await sleep(6500);
  check(/옵시디언에서 고침/.test(gh.headFiles()["0. 메인/메모/가.md"]) && /^동기화됨/.test(p.statusText()), "5초 뒤 깃허브에 올라가고 동기화됨");
  // 웹앱에서 고침 → 내려받기, 자기 쓰기로 다시 올리지 않음
  const commits = () => gh.calls.filter(c => c.startsWith("POST") && c.endsWith("/git/commits")).length, c0 = commits();
  gh.remoteEdit("0. 메인/- 0 업무일지.md", t => t + "웹앱\n", "웹앱");
  await p.syncNow(false); await sleep(5500);
  check(/웹앱/.test(dec(files.get("0. 메인/- 0 업무일지.md").buf)), "웹앱에서 고친 내용이 볼트로");
  check(commits() === c0, "내려받은 파일 때문에 다시 올리지 않음 (" + (commits() - c0) + "번 올림)");
  // 오프라인
  offline = true; notices.length = 0;
  userEdit("0. 메인/메모/가.md", "오프라인에서 고침\n"); await sleep(5500);
  check(/오프라인/.test(p.statusText()) && /아직 올리지 못한 변경 있음/.test(p.statusText()) && notices.some(n => /인터넷 연결이 없어/.test(n)), "오프라인: 못 올린 변경 있음 표시와 알림: " + p.statusText());
  offline = false; await p.syncNow(false);
  check(gh.headFiles()["0. 메인/메모/가.md"] === "오프라인에서 고침\n" && /^동기화됨/.test(p.statusText()), "연결되면 올라가고 표시가 돌아옴");
  // 1.8.1: 「0. 메인」 아래 pdf·html도 올리고, 폴더 밖 파일·README는 건드리지 않음
  files.set("0. 메인/자료/pdf/조직도.pdf", new TFile("0. 메인/자료/pdf/조직도.pdf", enc("%PDF-1.4"), ++clock));
  fire("create", files.get("0. 메인/자료/pdf/조직도.pdf")); await sleep(2600);
  await p.syncNow(false); await sleep(500);
  const H = gh.headFiles();
  check(H["0. 메인/자료/pdf/조직도.pdf"] === "%PDF-1.4" && !!H["0. 메인/자료/자료 색인.md"], "pdf와 자료 색인이 올라감");
  check(!H["카라비너 셋팅.md"] && H["README.md"] === "# obsidian-main\n" && !files.has("README.md"), "폴더 밖 파일은 올리지도 내려받지도 않음");
  check(sbCalls === 0, "웹앱(Supabase)으로는 아무것도 보내지 않음");
  // 1.9.1: 편집기에서 지운 줄이 바깥에서 옛 내용 그대로 되살아나면 올리지 않음
  {
    const S = "0. 메인/메모/가.md", before = gh.headFiles()[S];
    userEdit(S, ""); await sleep(5500);
    check(gh.headFiles()[S] === "" && !Object.keys(p.syncCfg().edited || {}).length, "편집기에서 지운 내용은 올라가고 「고침」 표시는 비워짐");
    notices.length = 0;
    outsideEdit(S, before); await sleep(5500);
    check(gh.headFiles()[S] === "" && dec(files.get(S).buf) === "" && notices.some(n => /옛 내용으로 되돌아간 파일 1개/.test(n)), "바깥에서 옛 내용이 되살아나면 올리지 않고 최신 내용으로 되돌림");
    await sleep(4000); userEdit(S, before); await sleep(5500);
    check(gh.headFiles()[S] === before, "편집기에서 직접 옛 모양으로 되돌리면 올라감");
  }
  console.log(fails ? `실패 ${fails}개` : "모두 통과");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
