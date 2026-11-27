// 웹앱 동작 시험: 처음 내려받기 → 앱 표시 → 쓰기·올리기 → 오프라인 대기 → 충돌 고르기
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path");
const MockGH = require("./mockgh");
const BASE = process.env.BASE || "http://localhost:8123/";
const OUT = process.env.OUT || "/tmp";

function seedFrom(dir) {
  const o = {};
  (function walk(d, pre) {
    for (const n of fs.readdirSync(d)) {
      if (n.startsWith(".")) continue;
      const f = path.join(d, n), st = fs.statSync(f);
      if (st.isDirectory()) walk(f, pre + n + "/");
      else if (/\.md$/i.test(n)) o[(pre + n).normalize("NFC")] = fs.readFileSync(f, "utf8");
    }
  })(dir, "");
  return o;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0;
const check = (ok, msg) => { console.log((ok ? "✓ " : "✗ ") + msg); if (!ok) fails++; };

(async () => {
  const gh = new MockGH();
  gh.seed(seedFrom(process.argv[2]));
  const mainPath = Object.keys(gh.headFiles()).find(p => p.endsWith("- 0 업무일지.md"));
  const todoPath = Object.keys(gh.headFiles()).find(p => /업무일지 구성품\/To-Do\.md$/.test(p));
  console.log("seed files", Object.keys(gh.headFiles()).length, mainPath, todoPath);

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1400, height: 900 } });
  await ctx.route("https://api.github.com/**", async route => {
    if (gh.down) return route.abort("internetdisconnected");
    const req = route.request();
    const r = gh.handle(req.method(), req.url(), req.postData() ? JSON.parse(req.postData()) : null);
    await route.fulfill({ status: r.status, contentType: "application/json", body: r.body, headers: { "access-control-allow-origin": "*" } });
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", e => errs.push(e.message));
  page.on("console", m => { if (m.type() === "error") errs.push(m.text()); });
  await page.goto(BASE);
  await page.waitForSelector("#login:not([hidden])");
  await page.fill("#fOwner", "tester"); await page.fill("#fRepo", "worklog-data"); await page.fill("#fToken", "github_pat_TEST");
  await page.click("#loginForm button[type=submit]");
  await page.waitForSelector("#app:not([hidden])", { timeout: 30000 });
  const fr = page.frameLocator("#app");
  const appFrame = () => page.frames().find(f => f.url().includes("app.html"));
  await sleep(3000);
  await page.screenshot({ path: OUT + "/01-loaded.png" });
  const status = await appFrame().evaluate(() => document.getElementById("status") && document.getElementById("status").textContent);
  check(/연결됨/.test(status || ""), "앱이 깃허브 사본으로 열림: " + status);
  const panelCount = await appFrame().evaluate(() => document.querySelectorAll(".panel, section").length);
  check(panelCount > 3, "패널 표시 " + panelCount);

  // 1) 쓰기 → 올리기
  await appFrame().evaluate(() => addTodo("웹앱 시험 할 일"));
  await sleep(4500);
  check(gh.headFiles()[todoPath].includes("웹앱 시험 할 일"), "To-Do 추가가 깃허브에 올라감");
  check((await page.textContent("#pill")).includes("동기화됨"), "표시: " + await page.textContent("#pill"));

  // 2) 오프라인 → 대기 → 연결되면 올라감
  gh.down = true;
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await appFrame().evaluate(() => addTodo("오프라인 할 일"));
  await sleep(4000);
  const pillOff = await page.textContent("#pill");
  check(/대기 1건/.test(pillOff), "오프라인 대기 표시: " + pillOff);
  check(!gh.headFiles()[todoPath].includes("오프라인 할 일"), "오프라인 동안은 안 올라감");
  // 새로고침해도 기기에 남아 있는지
  await page.reload(); await page.waitForSelector("#app:not([hidden])", { timeout: 30000 }); await sleep(2500);
  const kept = await appFrame().evaluate(() => document.body.innerText.includes("오프라인 할 일"));
  check(kept, "오프라인 중 새로고침해도 기기에 남아 있음");
  gh.down = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await sleep(4000);
  check(gh.headFiles()[todoPath].includes("오프라인 할 일"), "연결되면 대기 내용이 올라감");

  // 3) 다른 기기 변경 받아오기 (다른 줄)
  gh.remoteEdit(todoPath, s => s.replace("웹앱 시험 할 일", "웹앱 시험 할 일\n다른 기기에서 추가"), "[아이폰] To-Do");
  await page.evaluate(() => window.__wl.sync());
  await sleep(3000);
  const got = await appFrame().evaluate(() => document.body.innerText.includes("다른 기기에서 추가"));
  check(got, "다른 기기 변경이 화면에 반영됨");

  // 4) 같은 줄 충돌
  gh.down = true;
  await page.evaluate((TP) => { const w = window.__wl; const r = w.files.get(TP); w.vfs.writeText(r.path, r.text.replace("다른 기기에서 추가", "이 기기에서 고침")); }, todoPath);
  console.log("LOCAL-before", await page.evaluate((TP) => { const w = window.__wl; const r = w.files.get(TP); return JSON.stringify({dirty:r.dirty, t:r.text.slice(-120)}); }, todoPath));
  gh.remoteEdit(todoPath, s => s.replace("다른 기기에서 추가", "아이폰에서 고침"));
  gh.down = false;
  await page.evaluate(() => window.__wl.sync());
  await sleep(3000);
  console.log(await page.evaluate((TP) => { const w = window.__wl; const r = w.files.get(TP); return JSON.stringify({ e: w.state.error, c: w.state.conflicts.length, dirty: r.dirty, conflict: r.conflict, t: r.text.slice(-200) }); }, todoPath));
  console.log("REMOTE", gh.headFiles()[todoPath].slice(-200));
  const pillC = await page.textContent("#pill");
  check(/충돌 1건/.test(pillC), "충돌 표시: " + pillC);
  await page.click("#pill");
  await page.waitForSelector("#conf:not([hidden])");
  await page.screenshot({ path: OUT + "/02-conflict.png" });
  const items = await page.$$eval("#conf input[type=checkbox]", a => a.length);
  check(items === 2, "고를 항목 2개 (살리기 1, 지우기 1): " + items);
  await page.click("#confAll");
  await page.click("#confApply");
  await sleep(4000);
  const final = gh.headFiles()[todoPath];
  check(final.includes("이 기기에서 고침") && !final.includes("아이폰에서 고침"), "전체 선택 → 이 기기 내용으로 정리되어 올라감");
  check(!fails || true, "");

  // 5) 아이폰 화면 1열
  const m = await browser.newContext({ serviceWorkers: "block", viewport: { width: 390, height: 844 }, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0 Mobile/15E148 Safari/604.1", deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await m.route("https://api.github.com/**", async route => { const req = route.request(); const r = gh.handle(req.method(), req.url(), req.postData() ? JSON.parse(req.postData()) : null); await route.fulfill({ status: r.status, contentType: "application/json", body: r.body }); });
  const mp = await m.newPage();
  await mp.goto(BASE); await mp.waitForSelector("#login:not([hidden])");
  await mp.fill("#fOwner", "tester"); await mp.fill("#fToken", "github_pat_TEST"); await mp.click("#loginForm button[type=submit]");
  await mp.waitForSelector("#app:not([hidden])", { timeout: 30000 }); await sleep(3000);
  const one = await mp.frames().find(f => f.url().includes("app.html")).evaluate(() => document.documentElement.classList.contains("onecol"));
  check(one, "아이폰은 1열");
  await mp.screenshot({ path: OUT + "/03-iphone.png" });

  console.log("API 호출 수", gh.calls.length);
  console.log("오류", errs.filter(e => !/favicon/.test(e)).slice(0, 10));
  console.log(fails ? `실패 ${fails}개` : "모두 통과");
  await browser.close();
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
