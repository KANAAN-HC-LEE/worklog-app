// 볼트 안 HTML 페이지(주말근무) 데이터가 깃허브에 저장되는지 시험
const { chromium, devices } = require("playwright");
const fs = require("fs"), path = require("path");
const MockGH = require("./mockgh");
const BASE = process.env.BASE || "http://localhost:8123/";
const OUT = process.env.OUT || "/tmp";
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const check = (ok, msg) => { console.log((ok ? "✓ " : "✗ ") + msg); if (!ok) fails++; };
function seedFrom(dir){ const o = {}; (function walk(d, pre){ for (const n of fs.readdirSync(d)){ if (n.startsWith(".")) continue; const f = path.join(d, n), st = fs.statSync(f); if (st.isDirectory()) walk(f, pre + n + "/"); else if (/\.md$/i.test(n)) o[(pre + n).normalize("NFC")] = fs.readFileSync(f, "utf8"); } })(dir, ""); return o; }
const PAGE = "0. 메인/자료/주말근무/1. 주말근무.html", DATA = "0. 메인/자료/주말근무/1. 주말근무 데이터.json";
async function open(browser, gh, opts){
  const ctx = await browser.newContext({ serviceWorkers: "block", ...opts });
  await ctx.route("https://api.github.com/**", async route => { const q = route.request(); const r = gh.handle(q.method(), q.url(), q.postData() ? JSON.parse(q.postData()) : null); await route.fulfill({ status: r.status, contentType: "application/json", body: r.body, headers: { "access-control-allow-origin": "*" } }); });
  const page = await ctx.newPage(); page.errs = [];
  page.on("pageerror", e => page.errs.push(e.message));
  await page.goto(BASE); await page.waitForSelector("#login:not([hidden])");
  await page.fill("#fOwner", "tester"); await page.fill("#fRepo", "worklog-data"); await page.fill("#fToken", "github_pat_TEST");
  await page.click("#loginForm button[type=submit]"); await page.waitForSelector("#app:not([hidden])", { timeout: 30000 }); await sleep(3500);
  const A = page.frames().find(f => f.url().includes("app.html"));
  await A.click('.tabs button[data-tab="pdf"]'); await A.waitForFunction(() => dItems.length >= 5, null, { timeout: 20000 }); await sleep(500);
  await A.evaluate(() => dOpen(dItems.find(i => /주말/.test(i.name.normalize("NFC")))));
  await A.waitForSelector("#pdfFrameWrap iframe"); await sleep(1500);
  page.W = page.frames().find(f => f.url().startsWith("blob:"));
  return page;
}
const data = gh => JSON.parse(gh.headFiles()[DATA] || "{}")["weekendDuty.v1"];
(async () => {
  const gh = new MockGH();
  const seed = seedFrom(process.argv[2]);
  const hk = Object.keys(seed).find(p => p.endsWith("HTML 목록.md"));
  seed[hk] = seed[hk].normalize("NFC").replace("/Users/hc.lee/Desktop/업무/91. 주말근무/1. 주말근무.html", PAGE);
  seed[PAGE] = fs.readFileSync(__dirname + "/fixtures/weekend.html", "utf8");
  seed[DATA] = JSON.stringify({ "weekendDuty.v1": JSON.parse(fs.readFileSync(__dirname + "/fixtures/weekend.json", "utf8")) }, null, 1);
  gh.seed(seed);
  const browser = await chromium.launch();
  const page = await open(browser, gh, { viewport: { width: 1400, height: 900 } });
  const W = page.W;
  check(!!W, "자료 탭에서 주말근무 페이지 열림");
  const rows = await W.$$eval("#weeksBody tr", r => r.length);
  check(rows === 13, "깃허브 데이터로 13주 표시: " + rows);
  const memo = await W.$$eval("#weeksBody .memo", m => m.map(x => x.value));
  check(memo.includes("황민주 차장님 출근(노카운트)"), "11-27 내보낸 파일의 메모가 보임");
  await page.screenshot({ path: OUT + "/w1-page.png" });
  // 메모 고치기
  await W.fill("#weeksBody tr:first-child .memo", "시험 메모 바꿈");
  await W.dispatchEvent("#weeksBody tr:first-child .memo", "input");
  await sleep(6000);
  const d1 = data(gh);
  check(d1 && d1.weeks[0].memo === "시험 메모 바꿈", "고친 메모가 깃허브 데이터 파일에 저장");
  check(d1 && d1.people.length === 6 && d1.weeks.length === 13, "나머지 데이터 그대로");
  check(await page.evaluate(() => !localStorage.getItem("weekendDuty.v1")), "브라우저 저장소에는 따로 남기지 않음");
  // 다른 기기
  const ph = await open(browser, gh, { ...devices["iPhone 13"] });
  const memo2 = await ph.W.$eval("#weeksBody tr:first-child .memo", x => x.value);
  check(memo2 === "시험 메모 바꿈", "아이폰에서도 같은 내용");
  await ph.screenshot({ path: OUT + "/w2-iphone.png" });
  // 아이폰에서 사람 추가 → 맥에서 다시 열면 보임
  await ph.W.fill("#newName", "새 직원님"); await ph.W.click("#addPersonBtn"); await sleep(6000);
  check(data(gh).people.some(p => p.name === "새 직원님"), "아이폰에서 추가한 인원 저장");
  // 맥 쪽: 오래된 화면에서 고치면 확인 창
  let asked = "";
  page.on("dialog", d => { asked = d.message(); d.accept(); });
  await page.evaluate(() => window.__wl.sync({})); await sleep(3000);
  await W.fill("#weeksBody tr:nth-child(2) .memo", "맥에서 고침"); await W.dispatchEvent("#weeksBody tr:nth-child(2) .memo", "input"); await sleep(3000);
  check(/다른 기기에서/.test(asked), "다른 기기에서 바뀐 뒤 고치면 물어봄");
  await sleep(1500);
  const A = page.frames().find(f => f.url().includes("app.html"));
  const W2 = page.frames().find(f => f.url().startsWith("blob:"));
  check(W2 && (await W2.$$eval("#people input", x => x.map(i => i.value))).includes("새 직원님"), "다시 불러오면 아이폰 내용이 보임");
  check(!page.errs.length && !ph.errs.length, "페이지 오류 없음 " + page.errs.concat(ph.errs).join(" | "));
  console.log(fails ? `실패 ${fails}개` : "모두 통과");
  await browser.close(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
