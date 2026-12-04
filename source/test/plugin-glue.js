// 플러그인 연결부 시험: 가짜 obsidian 모듈로 main.js 를 띄워 설정 → 동기화 → 오프라인 표시까지
const Module = require("module"), fs = require("fs"), path = require("path");
const MockGH = require("./mockgh");
const MockSB = require("./mocksb");
const msb = new MockSB(); const boss = msb.addUser("boss@x.com", { status: "active", is_root: true });
let fails = 0; const check = (ok, msg) => { console.log((ok ? "✓ " : "✗ ") + msg); if (!ok) fails++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const gh = new MockGH(); gh.seed({ "0. 메인/- 0 업무일지.md": "업무일지\n", "메모/가.md": "가\n" });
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
const userEdit = (p, t) => { files.set(p, new TFile(p, enc(t), ++clock)); fire("modify", files.get(p)); };
for (const [p, t] of Object.entries(gh.headFiles())) files.set(p, new TFile(p, enc(t), clock));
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
    if (url.startsWith("https://tidzulhmfcsupzxoxicd.supabase.co")){ const h = {}; for (const [k, v] of Object.entries(headers || {})) h[k.toLowerCase()] = v; const r = msb.handle(method, url, h, body ? JSON.parse(body) : null); return { status: r.status, json: r.body ? JSON.parse(r.body) : null }; }
    if (!/^Bearer github_pat_/.test(headers.Authorization)) return { status: 401, json: { message: "Bad credentials" } };
    const r = gh.handle(method, url, body ? JSON.parse(body) : null); return { status: r.status, json: JSON.parse(r.body) };
  },
};
global.window = { localStorage: (() => { const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } }; })(), setInterval: () => 0, setTimeout };
global.document = { visibilityState: "visible" };
const origLoad = Module._load;
Module._load = function(req, ...a){ return req === "obsidian" ? obsidian : origLoad.call(this, req, ...a); };
const Plug = require(path.join(__dirname, "../plugin/dist/main.js"));
(async () => {
  const app = { vault, workspace: { getLeavesOfType: () => [], onLayoutReady: f => f() }, fileManager: {} };
  const p = new Plug(app); await p.onload();
  check(/꺼짐/.test(p.sb.text), "처음엔 꺼짐 표시: " + p.sb.text);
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
  userEdit("메모/가.md", "가\n옵시디언에서 고침\n");
  check(/올릴 변경 있음/.test(p.statusText()), "고치자마자 「올릴 변경 있음」");
  await sleep(6500);
  check(/옵시디언에서 고침/.test(gh.headFiles()["메모/가.md"]) && /^동기화됨/.test(p.statusText()), "5초 뒤 깃허브에 올라가고 동기화됨");
  // 웹앱에서 고침 → 내려받기, 자기 쓰기로 다시 올리지 않음
  const commits = () => gh.calls.filter(c => c.startsWith("POST") && c.endsWith("/git/commits")).length, c0 = commits();
  gh.remoteEdit("0. 메인/- 0 업무일지.md", t => t + "웹앱\n", "웹앱");
  await p.syncNow(false); await sleep(5500);
  check(/웹앱/.test(dec(files.get("0. 메인/- 0 업무일지.md").buf)), "웹앱에서 고친 내용이 볼트로");
  check(commits() === c0, "내려받은 파일 때문에 다시 올리지 않음 (" + (commits() - c0) + "번 올림)");
  // 오프라인
  offline = true; notices.length = 0;
  userEdit("메모/가.md", "오프라인에서 고침\n"); await sleep(5500);
  check(/오프라인/.test(p.statusText()) && /아직 올리지 못한 변경 있음/.test(p.statusText()) && notices.some(n => /인터넷 연결이 없어/.test(n)), "오프라인: 못 올린 변경 있음 표시와 알림: " + p.statusText());
  offline = false; await p.syncNow(false);
  check(gh.headFiles()["메모/가.md"] === "오프라인에서 고침\n" && /^동기화됨/.test(p.statusText()), "연결되면 올라가고 표시가 돌아옴");
  // 1.7.0: 볼트 pdf·html은 깃허브에 안 올리고, 「자료 색인.md」로 목록만 올린다
  files.set("0. 메인/자료/pdf/조직도.pdf", new TFile("0. 메인/자료/pdf/조직도.pdf", enc("%PDF-1.4"), ++clock));
  files.set("0. 메인/자료/html/회의/주간회의록.html", new TFile("0. 메인/자료/html/회의/주간회의록.html", enc("<p>x</p>"), ++clock));
  fire("create", files.get("0. 메인/자료/pdf/조직도.pdf")); await sleep(2600);
  const idx = files.get("0. 메인/자료/자료 색인.md");
  check(!!idx && /## pdf\n- 조직도 \| 0\. 메인\/자료\/pdf\/조직도\.pdf/.test(dec(idx.buf)) && /## html\n- 주간회의록 \| 0\. 메인\/자료\/html\/회의\/주간회의록\.html/.test(dec(idx.buf)), "볼트 pdf·html 목록으로 「자료 색인.md」를 만듦");
  await p.syncNow(false); await sleep(500);
  const H = gh.headFiles();
  check(!!H["0. 메인/자료/자료 색인.md"] && !Object.keys(H).some(k => /\.(pdf|html)$/.test(k)), "깃허브에는 색인만 올라가고 pdf·html은 안 올라감");
  const c1 = idx.stat.mtime; await p.writeJaryoIndex();
  check(files.get("0. 메인/자료/자료 색인.md").stat.mtime === c1, "목록이 같으면 다시 쓰지 않음");
  // 웹앱(Supabase) 동기화: 연결 코드 넣고 켜면 볼트 글 파일이 올라가고, 웹앱에서 고친 것이 내려옴
  check(!/웹앱/.test(p.sb.text), "웹앱 동기화는 처음엔 표시 없음");
  p.saveSbCfg({ on: true }); await p.syncNow(true);
  check(notices.some(n => /연결 코드/.test(n)), "연결 코드가 없으면 안내");
  p.saveSbCfg({ sbSess: { refresh: "r-" + boss } }); await p.syncNow(true);
  check(msb.content(boss)["메모/가.md"] === "오프라인에서 고침\n" && /웹앱 ✓/.test(p.sb.text) && /깃허브 ✓/.test(p.sb.text), "웹앱에 올라가고 두 동기화 모두 표시: " + p.sb.text);
  check(!JSON.stringify(msb.content(boss)).includes("r-"), "연결 코드는 웹앱 파일에 들어가지 않음");
  msb.serverEdit(boss, "메모/가.md", () => "웹앱에서 고침\n");
  await p.syncNow(false);
  check(dec(files.get("메모/가.md").buf) === "웹앱에서 고침\n", "웹앱에서 고친 것이 볼트로");
  check(gh.headFiles()["메모/가.md"] === "웹앱에서 고침\n", "깃허브(백업)에도 같은 내용이 올라감");
  p.saveSbCfg({ sbSess: { refresh: "r-bad" } }); notices.length = 0; await p.syncNow(false);
  check(/연결 코드가 없습니다/.test(p.sbStatusText()) && notices.some(n => /만료/.test(n)), "연결 코드가 만료되면 알림, 상태는 코드 없음: " + p.sbStatusText());
  console.log(fails ? `실패 ${fails}개` : "모두 통과");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
