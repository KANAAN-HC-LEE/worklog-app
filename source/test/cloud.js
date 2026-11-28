// 원드라이브·아이클라우드 자료 시험
const { chromium, devices } = require("playwright");
const fs = require("fs"), path = require("path");
const MockGH = require("./mockgh");
const BASE = process.env.BASE || "http://localhost:8123/";
const OUT = process.env.OUT || "/tmp";
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const check = (ok, msg) => { console.log((ok ? "✓ " : "✗ ") + msg); if (!ok) fails++; };
function seedFrom(dir){ const o = {}; (function walk(d, pre){ for (const n of fs.readdirSync(d)){ if (n.startsWith(".")) continue; const f = path.join(d, n), st = fs.statSync(f); if (st.isDirectory()) walk(f, pre + n + "/"); else if (/\.md$/i.test(n)) o[(pre + n).normalize("NFC")] = fs.readFileSync(f, "utf8"); } })(dir, ""); return o; }
async function open(browser, gh, opts){
  const ctx = await browser.newContext({ serviceWorkers: "block", ...opts });
  await ctx.route("https://api.github.com/**", async route => { const q = route.request(); const r = gh.handle(q.method(), q.url(), q.postData() ? JSON.parse(q.postData()) : null); await route.fulfill({ status: r.status, contentType: "application/json", body: r.body, headers: { "access-control-allow-origin": "*" } }); });
  await ctx.route(/1drv\.ms|icloud\.com/, r => r.fulfill({ status: 200, body: "ok" }));
  const page = await ctx.newPage(); page.errs = [];
  page.on("pageerror", e => page.errs.push(e.message));
  await page.goto(BASE); await page.waitForSelector("#login:not([hidden])");
  await page.fill("#fOwner", "tester"); await page.fill("#fRepo", "worklog-data"); await page.fill("#fToken", "github_pat_TEST");
  await page.click("#loginForm button[type=submit]"); await page.waitForSelector("#app:not([hidden])", { timeout: 30000 }); await sleep(3500);
  page.app = () => page.frames().find(f => f.url().includes("app.html"));
  const A = page.app(); await A.evaluate(() => { window.__opened = []; window.open = u => { window.__opened.push(u); return null; }; });
  await A.click('.tabs button[data-tab="pdf"]'); await A.waitForFunction(() => dItems.length >= 5, null, { timeout: 20000 }); await sleep(500);
  return page;
}
const listFile = gh => { const hf = gh.headFiles(); const k = Object.keys(hf).find(p => p.endsWith("/자료 목록.md")); return k ? hf[k].normalize("NFC") : ""; };
(async () => {
  const gh = new MockGH(); gh.seed(seedFrom(process.argv[2]));
  const browser = await chromium.launch();
  const answers = [];
  const page = await open(browser, gh, { viewport: { width: 1400, height: 900 } }); const A = page.app();
  page.on("dialog", d => { const a = answers.shift(); if (d.type() === "prompt") d.accept(a === undefined ? "" : a); else d.accept(); });
  const t = await A.textContent("#dList"); if (process.env.DBG) console.log(t.slice(0, 500), await A.evaluate(() => dItems.map(i => i.name).join(",")));
  check(/☁ 원드라이브 · 0\. 백업자료/.test(t), "원드라이브 자료는 클라우드 안 위치로 표시");
  await A.evaluate(() => dOpen(dItems.find(i => /회의록/.test(i.name)))); await sleep(600);
  const box = await A.textContent("#pdfFrameWrap");
  check(/원드라이브 웹 열기/.test(box) && /링크 넣기/.test(box) && /원드라이브 › 0\. 백업자료/.test(box), "링크 없으면 위치와 원드라이브 열기 안내");
  await page.screenshot({ path: OUT + "/k1-box.png" });
  answers.push("https://1drv.ms/w/s!TEST123");
  await A.click('#pdfFrameWrap [data-plink="1"]'); await sleep(4000);
  check(/- 관리팀 회의록_20261124 \| \/Users\/.+회의록_20261124\.html \| https:\/\/1drv\.ms\/w\/s!TEST123/.test(listFile(gh)), "링크가 목록 줄에 저장");
  await A.evaluate(() => dOpen(dItems.find(i => /회의록/.test(i.name)))); await sleep(500);
  check((await A.evaluate(() => window.__opened)).includes("https://1drv.ms/w/s!TEST123"), "링크가 있으면 다른 기기에서 링크로 열림");
  // 편집 창
  await A.evaluate(() => dOpenDlg(dItems.find(i => /회의록/.test(i.name))));
  check(await A.isVisible("#dLink") && (await A.inputValue("#dLink")) === "https://1drv.ms/w/s!TEST123", "편집 창에 다른 기기용 링크 칸과 값");
  await A.fill("#dTagsIn", "#회의"); await A.click("#dSave"); await sleep(3500);
  check(/회의록_20261124\.html \| https:\/\/1drv\.ms\/w\/s!TEST123 #회의/.test(listFile(gh)), "태그를 바꿔도 링크 유지");
  await A.evaluate(() => dOpenDlg(null, "")); await A.fill("#dLoc", "https://example.com/x"); await A.dispatchEvent("#dLoc", "input");
  check(!(await A.isVisible("#dLink")), "웹 주소에는 링크 칸 숨김");
  await A.click("#dCancel");
  // 아이클라우드 자료 추가
  await A.evaluate(() => dOpenDlg(null, "HTML"));
  await A.fill("#dName", "아이클라우드 문서"); await A.fill("#dLoc", "/Users/hc.lee/Library/Mobile Documents/com~apple~CloudDocs/업무/보고서.pdf"); await A.dispatchEvent("#dLoc", "input");
  check(/아이클라우드 자료/.test(await A.textContent("#dLocKind")), "아이클라우드 경로 알아봄");
  await A.click("#dSave"); await sleep(3500);
  await A.click("#dCheck"); await sleep(5000);
  check(await A.evaluate(() => dChecks[dItems.find(i => /회의록/.test(i.name)).loc]) === "ok", "링크 확인: 링크 있는 클라우드 자료 ✓");
  await page.screenshot({ path: OUT + "/k2-list.png" });
  // 아이폰
  const ph = await open(browser, gh, { ...devices["iPhone 13"] }); const P = ph.app();
  await P.evaluate(() => dOpen(dItems.find(i => i.name === "아이클라우드 문서"))); await sleep(600);
  const href = await P.getAttribute('#pdfFrameWrap a.btn', "href");
  check(/^shareddocuments:\/\/\/private\/var\/mobile\/Library\/Mobile%20Documents\/com~apple~CloudDocs\/%EC%97%85%EB%AC%B4\/%EB%B3%B4%EA%B3%A0%EC%84%9C\.pdf$/.test(href || ""), "아이폰: 파일 앱에서 열기 " + href);
  await ph.screenshot({ path: OUT + "/k3-iphone.png" });
  await P.evaluate(() => dOpen(dItems.find(i => /회의록/.test(i.name)))); await sleep(400);
  check((await P.evaluate(() => window.__opened)).includes("https://1drv.ms/w/s!TEST123"), "아이폰: 링크로 열림");
  // 맥 (링크 있어도 폴더 허락 전이면 링크로)
  const mac = await open(browser, gh, { viewport: { width: 1400, height: 900 }, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36" }); const M = mac.app();
  check(await M.evaluate(() => D_MAC), "맥으로 알아봄");
  await M.evaluate(() => { window.showDirectoryPicker = undefined; dOpen(dItems.find(i => /업무현황/.test(i.name))); }); await sleep(600);
  check(/경로 복사/.test(await M.textContent("#pdfFrameWrap")), "맥: 링크 없는 원드라이브 자료는 경로 안내 그대로");
  check(!page.errs.length && !ph.errs.length && !mac.errs.length, "페이지 오류 없음 " + page.errs.concat(ph.errs, mac.errs).join(" | "));
  console.log(fails ? `실패 ${fails}개` : "모두 통과");
  await browser.close(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
