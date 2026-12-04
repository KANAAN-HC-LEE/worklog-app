// 플러그인 안 자료 탭 시험: 가짜 볼트(메모리) + 플러그인과 같은 __worklogHost 로 앱(srcdoc)을 띄운다
// 쓰는 법: node test/plugin-jaryo.js  (먼저 plugin/build.py 로 dist/main.js 를 만든다)
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path");
const OUT = process.env.OUT || "/tmp";
const BASE = process.env.BASE || "http://localhost:8124/";  // 빈 페이지를 주는 아무 서버 (예: python3 -m http.server 8124)
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const check = (ok, msg) => { console.log((ok ? "✓ " : "✗ ") + msg); if (!ok) fails++; };
const mainJs = fs.readFileSync(path.join(__dirname, "../plugin/dist/main.js"), "utf8");
const APP = JSON.parse(mainJs.match(/^const APP_HTML = (.*);$/m)[1]);
const PDF = "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n";
const VAULT = {
  "0. 메인/- 0 업무일지.md": "---\nnoteID: x\n---\n![[일정 목록]]\n---\n",
  "0. 메인/업무일지 구성품/일정 목록.md": "---\nnoteID: x\n---\n---\n",
  "0. 메인/자료/자료 목록.md": "\n## 조직도\n- 변경 후 조직도 | /Users/hc.lee/Library/Mobile\\ Documents/iCloud\\~md\\~obsidian/Documents/IOS/0. 메인/자료/pdf/조직도.pdf #조직도\n\n## 맥\n- 회의록 | /Users/hc.lee/Desktop/업무/회의록.html\n",
  "0. 메인/자료/pdf/조직도.pdf": PDF,
  "0. 메인/자료/html/주간회의록.html": "<html><head><title>t</title></head><body><h1 id=h>주간회의</h1><script>localStorage.setItem('k','v1')</script></body></html>",
  "0. 메인/자료/html/회의/관리팀.htm": "<p>관리팀</p>",
};
const ABS = { "/Users/hc.lee/Desktop/업무/회의록.html": "<h1 id=abs>맥 파일</h1>" };

async function run(isMobile, vp){
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: vp || (isMobile ? { width: 390, height: 844 } : { width: 1400, height: 900 }) });
  const errs = []; page.on("pageerror", e => errs.push(e.message));
  page.on("dialog", d => d.accept());
  await page.goto(BASE);
  await page.evaluate(({ VAULT, ABS, isMobile }) => {
    const enc = s => new TextEncoder().encode(s);
    const files = new Map(Object.entries(VAULT).map(([k, v]) => [k, enc(v)]));
    window.__opened = []; window.__writes = [];
    const err = n => { const e = new Error(n); e.name = n; return e; };
    const kids = p => { const pre = p ? p + "/" : "", fo = new Set(), fi = new Set(); for (const k of files.keys()) if (k.startsWith(pre)){ const r = k.slice(pre.length), i = r.indexOf("/"); if (i < 0) fi.add(r); else fo.add(r.slice(0, i)); } return { fo, fi }; };
    class FileH { constructor(p){ this.kind = "file"; this._p = p; this.name = p.split("/").pop(); }
      async getFile(){ const b = files.get(this._p); return { name: this.name, size: b.length, lastModified: 1, type: "", text: async () => new TextDecoder().decode(b), arrayBuffer: async () => b.slice().buffer }; }
      async createWritable(){ const p = this._p, parts = []; return { write: async d => parts.push(typeof d === "string" ? enc(d) : new Uint8Array(d.buffer || d)), close: async () => { const n = parts.reduce((a, c) => a + c.length, 0), o = new Uint8Array(n); let i = 0; for (const c of parts){ o.set(c, i); i += c.length; } files.set(p, o); __writes.push(p); } }; }
      async queryPermission(){ return "granted"; } async requestPermission(){ return "granted"; } }
    class DirH { constructor(p, name){ this.kind = "directory"; this._p = p; this.name = name || p.split("/").pop(); }
      _c(n){ return this._p ? this._p + "/" + n : n; }
      async getDirectoryHandle(n, o = {}){ const p = this._c(n); if ([...files.keys()].some(k => k.startsWith(p + "/")) || o.create) return new DirH(p); throw err("NotFoundError"); }
      async getFileHandle(n, o = {}){ const p = this._c(n); if (files.has(p)) return new FileH(p); if (o.create){ files.set(p, new Uint8Array(0)); return new FileH(p); } throw err("NotFoundError"); }
      async *entries(){ const { fo, fi } = kids(this._p); for (const n of fo) yield [n, new DirH(this._c(n))]; for (const n of fi) yield [n, new FileH(this._c(n))]; }
      async removeEntry(n){ files.delete(this._c(n)); }
      async queryPermission(){ return "granted"; } async requestPermission(){ return "granted"; } }
    window.__files = files;
    window.__worklogHost = { root: new DirH("", "IOS"), vaultName: "IOS", isMobile,
      openLink(){}, openFile: async p => { __opened.push(p); }, reorganize: null,
      readAbs: isMobile ? null : async p => { if (!(p in ABS)) throw new Error("ENOENT " + p); return enc(ABS[p]).buffer; } };
  }, { VAULT, ABS, isMobile });
  await page.evaluate(html => { const f = document.createElement("iframe"); f.style.cssText = "width:100vw;height:100vh;border:0"; f.srcdoc = html; document.body.appendChild(f); }, APP);
  await sleep(3000);
  const A = page.frames()[1];
  await A.evaluate(() => showTab("pdf")); await sleep(2500);
  const tag = vp ? "[아이패드] " : isMobile ? "[아이폰] " : "[맥] ";
  const txt = await A.textContent("#dList");
  check(/html 폴더 \(자동\)/.test(txt) && /주간회의록/.test(txt) && /관리팀/.test(txt), tag + "html 폴더 자동 목록 (하위 폴더 포함)");
  check(/pdf 폴더 \(자동\)/.test(txt) && /조직도/.test(txt), tag + "pdf 폴더 자동 목록");
  // html 열기 → 탭 안 iframe, 입력값은 옆 「… 데이터.json」에 저장
  await A.click('[data-dhtml="주간회의록.html"]'); await sleep(2500);
  await sleep(500); const inner = A.childFrames()[0];
  check(!!inner && (await inner.textContent("#h")) === "주간회의", tag + "html이 탭 안에서 열림");
  const dj = await page.evaluate(() => { const b = __files.get("0. 메인/자료/html/주간회의록 데이터.json"); return b ? new TextDecoder().decode(b) : null; });
  check(!!dj && /"k": "v1"/.test(dj), tag + "html 페이지 저장값이 볼트 옆 파일에 저장");
  // pdf 열기
  await A.click('[data-dpdf="조직도.pdf"]'); await sleep(1500);
  const opened = await page.evaluate(() => __opened.slice());
  if (isMobile) check(opened.includes("0. 메인/자료/pdf/조직도.pdf") && /옵시디언 PDF 화면/.test(await A.textContent("#pdfFrameWrap")), tag + "pdf는 옵시디언 PDF 화면으로 열기");
  else check(!opened.length && !!(await A.$("#pdfFrameWrap iframe")), tag + "pdf는 앱 안에서 보기");
  // 맥 경로로 적은 볼트 PDF(조직도) → 볼트 파일로
  await page.evaluate(() => { __opened.length = 0; });
  await A.evaluate(() => dOpen(dItems.find(i => i.name === "변경 후 조직도"))); await sleep(1500);
  if (isMobile) check((await page.evaluate(() => __opened.slice())).includes("0. 메인/자료/pdf/조직도.pdf"), tag + "맥 경로로 적은 볼트 PDF도 열림");
  else check(!!(await A.$("#pdfFrameWrap iframe")) && /0\. 메인\/자료\/pdf\/조직도\.pdf/.test(await A.textContent("#pdfName")), tag + "맥 경로로 적은 볼트 PDF는 볼트 파일로 열림");
  // 맥 경로 html: 맥은 바로 읽고, 아이폰은 경로만 + 경로 열기 명령
  await A.evaluate(() => dOpen(dItems.find(i => i.name === "회의록"))); await sleep(2000);
  if (isMobile){ const w = await A.textContent("#pdfFrameWrap"); console.log("   안내:", w.slice(0,120)); check(!(await A.$("#pdfFrameWrap iframe")) && /맥에만 있어서/.test(w), tag + "맥 경로 자료는 경로 안내"); }
  else { const f = A.childFrames()[0]; check(!!f && (await f.textContent("#abs")) === "맥 파일", tag + "맥 경로 html을 폴더 허락 없이 바로 열기"); }
  check(!(await A.$eval("#pdfPathCmd", b => b.hidden)), tag + "「경로 열기 명령 복사」 보임");
  // 자료 추가는 볼트 「자료 목록.md」에 저장
  await A.evaluate(() => dOpenDlg(null, "맥")); await A.fill("#dName", "새 자료"); await A.fill("#dLoc", "https://example.com"); await A.click("#dSave"); await sleep(1500);
  const list = await page.evaluate(() => new TextDecoder().decode(__files.get("0. 메인/자료/자료 목록.md")));
  check(/## 맥\n- 회의록 \|.+\n- 새 자료 \| https:\/\/example\.com/.test(list), tag + "자료 추가가 볼트 자료 목록.md에 저장");
  // 새 html 파일이 생기면 목록 다시 읽기
  await page.evaluate(() => { __files.set("0. 메인/자료/html/새 페이지.html", new TextEncoder().encode("<p>x</p>")); document.querySelector("iframe").contentWindow.__worklogRefresh({ files: true }); }); await sleep(1500);
  check(/새 페이지/.test(await A.textContent("#dList")), tag + "새 html 파일 알림 → 목록 갱신");
  // 목록 숨기기 → 보기 칸이 화면 높이를 거의 다 씀
  await A.click('[data-dhtml="주간회의록.html"]'); await sleep(1200);
  const before = await A.$eval("#pdfFrameWrap", e => e.getBoundingClientRect().height);
  await A.click("#sideToggle"); await sleep(800);
  const after = await A.$eval("#pdfFrameWrap", e => e.getBoundingClientRect().height), vh = (vp || { height: isMobile ? 844 : 900 }).height;
  check(after >= vh * 0.7, tag + `목록 숨기면 보기 칸이 커짐 (${Math.round(before)} → ${Math.round(after)}px, 화면 ${vh}px)`);
  await page.screenshot({ path: OUT + `/pj-${vp ? "p" : isMobile ? "m" : "d"}-noside.png` });
  await A.click("#sideToggle"); await sleep(500);
  await page.screenshot({ path: OUT + `/pj-${vp ? "p" : isMobile ? "m" : "d"}.png` });
  check(await A.$eval(".tabs button[data-tab=notice]", b => b.hidden), tag + "공지 탭 숨김");
  check(!errs.length, tag + "스크립트 오류 없음 " + errs.join(" | "));
  await browser.close();
}
(async () => {
  await run(false); await run(true); await run(true, { width: 820, height: 1180 });
  console.log(fails ? `실패 ${fails}개` : "모두 통과"); process.exit(fails ? 1 : 0);
})();
