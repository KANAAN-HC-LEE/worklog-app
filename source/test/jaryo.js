// 자료 탭 시험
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
  const page = await ctx.newPage(); page.errs = [];
  page.on("pageerror", e => page.errs.push(e.message));
  await page.goto(BASE); await page.waitForSelector("#login:not([hidden])");
  await page.fill("#fOwner", "tester"); await page.fill("#fRepo", "worklog-data"); await page.fill("#fToken", "github_pat_TEST");
  await page.click("#loginForm button[type=submit]"); await page.waitForSelector("#app:not([hidden])", { timeout: 30000 }); await sleep(3500);
  page.app = () => page.frames().find(f => f.url().includes("app.html"));
  return page;
}
const listFile = gh => { const hf = gh.headFiles(); const k = Object.keys(hf).find(p => p.endsWith("/자료 목록.md")); return k ? hf[k] : ""; };
(async () => {
  const gh = new MockGH(); gh.seed(seedFrom(process.argv[2]));
  const browser = await chromium.launch();
  const page = await open(browser, gh, { viewport: { width: 1400, height: 900 } });
  const A = page.app();
  const answers = [];
  page.on("dialog", d => { const a = answers.shift(); if (d.type() === "prompt") d.accept(a === undefined ? "" : a); else d.accept(); });
  await A.click('.tabs button[data-tab="pdf"]'); await sleep(4000);
  check((await A.textContent('.tabs button[data-tab="pdf"]')) === "자료", "탭 이름 자료");
  const t0 = listFile(gh);
  check(/## HTML\n- 1\. 주말 근무 이력 \| \/Users\//.test(t0), "예전 HTML 목록이 HTML 카테고리로 옮겨짐");
  check(await A.evaluate(() => dItems.length === 5 && dItems.every(i => i.kind === "pc")), "HTML 5개는 PC 경로");
  // 카테고리 만들기
  answers.push("업무"); await A.click("#dCatBtn"); await sleep(4000);
  answers.push("양식"); await A.evaluate(() => dAddCat("업무")); await sleep(4000);
  check(/## 업무\n/.test(listFile(gh)) && /## 업무\/양식/.test(listFile(gh)), "카테고리·하위 카테고리 저장");
  // 자료 추가: 볼트 노트, 볼트 폴더, 웹 주소, PC 엑셀
  const add = async (name, loc, cat, tags) => {
    await A.evaluate(c => dOpenDlg(null, c), cat);
    await A.fill("#dName", name); await A.fill("#dLoc", loc); await A.fill("#dTagsIn", tags || "");
    await A.click("#dSave"); await sleep(3500);
  };
  await add("업무일지 기준", "0. 메인/- 0 업무일지.md", "업무", "#기준");
  await add("달력 폴더", "0. 메인/달력/", "업무", "");
  await add("테스트 사이트", BASE + "manifest.webmanifest", "업무/양식", "#양식 #웹");
  await add("인사 엑셀", "/Users/hc.lee/Desktop/업무/인사.xlsx", "업무/양식", "#양식");
  await add("없는 파일", "0. 메인/없음.pdf", "", "");
  const t1 = listFile(gh);
  check(/## 업무\n- 업무일지 기준 \| 0\. 메인\/- 0 업무일지\.md #기준\n- 달력 폴더 \| 0\. 메인\/달력\//.test(t1), "업무 카테고리에 줄 추가");
  check(/## 업무\/양식\n- 테스트 사이트 \| http.+ #양식 #웹\n- 인사 엑셀 \| \/Users\/.+인사\.xlsx #양식/.test(t1), "하위 카테고리에 태그와 함께 추가");
  await page.screenshot({ path: OUT + "/j1-list.png" });
  // 태그·검색
  await A.click('#dTags [data-dtag="양식"]'); await sleep(300);
  check(await A.$$eval("#dList .ditem [data-dopen]", b => b.length) === 2, "태그 #양식으로 2개");
  await A.click('#dTags [data-dtag="양식"]'); await A.fill("#pdfSearch", "달력"); await sleep(300);
  check(await A.$$eval("#dList .ditem [data-dopen]", b => b.length) === 1, "검색 「달력」 1개");
  await A.fill("#pdfSearch", ""); await sleep(300);
  // 열기: 폴더, PC 엑셀(경로만), 노트
  await A.evaluate(() => dOpen(dItems.find(i => i.name === "달력 폴더"))); await sleep(800);
  check(/생일 목록/.test(await A.textContent("#pdfFrameWrap")) || (await A.$$eval("#pdfFrameWrap .dn", b => b.length)) > 1, "볼트 폴더 안 목록 보기");
  await A.evaluate(() => dOpen(dItems.find(i => i.name === "인사 엑셀"))); await sleep(500);
  check(/경로만/.test(await A.textContent("#pdfFrameWrap")) && /인사\.xlsx/.test(await A.textContent("#pdfFrameWrap")), "열 수 없는 PC 파일은 경로와 복사 버튼");
  await page.screenshot({ path: OUT + "/j2-path.png" });
  await A.evaluate(() => dOpen(dItems.find(i => i.name === "업무일지 기준"))); await sleep(1200);
  check(await A.evaluate(() => document.getElementById("pageDlg").open), "볼트 노트는 페이지 창으로 열림");
  await A.evaluate(() => document.getElementById("pageDlg").close());
  // 옮기기
  await A.evaluate(() => dMove(dItems.find(i => i.name === "없는 파일"), "업무")); await sleep(3500);
  check(/## 업무\n(?:- .*\n)*- 없는 파일 \|/.test(listFile(gh)), "다른 카테고리로 옮김");
  // 링크 확인
  await A.click("#dCheck"); await sleep(6000);
  const ck = await A.evaluate(() => ({ site: dChecks[dItems.find(i => i.name === "테스트 사이트").loc], none: dChecks["0. 메인/없음.pdf"], ok: dChecks["0. 메인/달력/"], pc: dChecks[dItems.find(i => i.name === "인사 엑셀").loc] }));
  check(ck.site === "ok" && ck.none === "bad" && ck.ok === "ok" && ck.pc === "na", "링크 확인 결과 " + JSON.stringify(ck));
  // 카테고리 이름 바꾸기
  answers.push("서식"); await A.evaluate(() => dRenameCat("업무/양식")); await sleep(3500);
  check(/## 업무\/서식\n- 테스트 사이트/.test(listFile(gh)), "하위 카테고리 이름 바꾸기");
  await page.screenshot({ path: OUT + "/j3-check.png" });
  // 아이폰
  const ph = await open(browser, gh, { ...devices["iPhone 13"] });
  const P = ph.app();
  await P.click('.tabs button[data-tab="pdf"]'); await sleep(3000);
  check(await P.$$eval("#dList .ditem", b => b.length) >= 9, "아이폰에서도 자료 목록");
  await ph.screenshot({ path: OUT + "/j4-iphone.png" });
  check(!page.errs.length && !ph.errs.length, "페이지 오류 없음 " + page.errs.concat(ph.errs).join(" | "));
  console.log(fails ? `실패 ${fails}개` : "모두 통과");
  await browser.close(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
