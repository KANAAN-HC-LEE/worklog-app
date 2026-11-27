// 사진 올리기 시험
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path");
const MockGH = require("./mockgh");
const BASE = process.env.BASE || "http://localhost:8123/";
const OUT = process.env.OUT || "/tmp";
const IMG = process.env.IMG;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const check = (ok, msg) => { console.log((ok ? "✓ " : "✗ ") + msg); if (!ok) fails++; };
function seedFrom(dir){ const o = {}; (function walk(d, pre){ for (const n of fs.readdirSync(d)){ if (n.startsWith(".")) continue; const f = path.join(d, n), st = fs.statSync(f); if (st.isDirectory()) walk(f, pre + n + "/"); else if (/\.md$/i.test(n)) o[(pre + n).normalize("NFC")] = fs.readFileSync(f, "utf8"); } })(dir, ""); return o; }
async function open(browser, gh){
  const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1400, height: 900 } });
  await ctx.route("https://api.github.com/**", async route => { const q = route.request(); const r = gh.handle(q.method(), q.url(), q.postData() ? JSON.parse(q.postData()) : null); await route.fulfill({ status: r.status, contentType: "application/json", body: r.body, headers: { "access-control-allow-origin": "*" } }); });
  const page = await ctx.newPage(); page.errs = [];
  page.on("pageerror", e => page.errs.push(e.message));
  await page.goto(BASE); await page.waitForSelector("#login:not([hidden])");
  await page.fill("#fOwner", "tester"); await page.fill("#fRepo", "worklog-data"); await page.fill("#fToken", "github_pat_TEST");
  await page.click("#loginForm button[type=submit]"); await page.waitForSelector("#app:not([hidden])", { timeout: 30000 }); await sleep(3500);
  page.app = () => page.frames().find(f => f.url().includes("app.html"));
  return page;
}
(async () => {
  const gh = new MockGH(); gh.seed(seedFrom(process.argv[2]));
  const todoPath = Object.keys(gh.headFiles()).find(p => /업무일지 구성품\/To-Do\.md$/.test(p));
  const browser = await chromium.launch();
  const page = await open(browser, gh), A = page.app();
  await A.evaluate(() => [...document.querySelectorAll("#p-todo .item .acts button")].find(b => b.textContent === "편집").click());
  check(await A.isVisible("#dlgPhotoBtn"), "편집 창에 📷 사진 버튼");
  await A.setInputFiles("#dlgPhotoFile", IMG);
  await A.waitForFunction(() => /!\[\[사진 .+\.jpg\]\]/.test(document.getElementById("dlgText").value), null, { timeout: 15000 });
  const v = await A.evaluate(() => document.getElementById("dlgText").value);
  check(/\n\t+!\[\[사진 [\d-]+ \d{6}\.jpg\]\]/.test(v), "사진이 하위 줄로 들어감");
  await page.screenshot({ path: OUT + "/p1-dlg.png" });
  await A.click("#dlgSave"); await sleep(6000);
  const hf = gh.headFiles();
  const imgPath = Object.keys(gh.headTree ? gh.headTree() : hf).find(p => /\/사진\/사진 .+\.jpg$/.test(p));
  check(/!\[\[사진 .+\.jpg\]\]/.test(hf[todoPath]), "To-Do.md 에 사진 링크 저장");
  const allPaths = await page.evaluate(() => [...window.__wl.files.keys()].filter(p => /\/사진\//.test(p) && !window.__wl.files.get(p).dirty));
  check(allPaths.length === 1, "사진 파일 깃허브로 올라감: " + allPaths.join(","));
  await A.waitForSelector("#p-todo img.embimg", { timeout: 8000 }).catch(() => {});
  const dims = await A.evaluate(() => { const i = document.querySelector("#p-todo img.embimg"); return i ? [i.naturalWidth, i.naturalHeight] : null; });
  check(dims && Math.max(...dims) <= 1600 && dims[0] > 0, "할 일 안에 사진 표시, 크기 " + dims);
  await A.click("#p-todo img.embimg");
  check(await A.isVisible("#imgView"), "누르면 크게 보기");
  await page.screenshot({ path: OUT + "/p2-view.png" });
  await A.click("#imgView");
  await page.screenshot({ path: OUT + "/p3-item.png" });
  // 다른 기기에서도 보이는지
  const pg2 = await open(browser, gh), B = pg2.app();
  await B.waitForSelector("#p-todo img.embimg", { timeout: 15000 }).catch(() => {});
  const d2 = await B.evaluate(() => { const i = document.querySelector("#p-todo img.embimg"); return i ? i.naturalWidth : 0; });
  check(d2 > 0, "다른 기기에서도 사진 보임");
  check(!page.errs.length && !pg2.errs.length, "페이지 오류 없음 " + page.errs.concat(pg2.errs).join(" | "));
  console.log(fails ? `실패 ${fails}개` : "모두 통과");
  await browser.close(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
