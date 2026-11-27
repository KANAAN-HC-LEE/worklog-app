// 일정별 반복 시험
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path");
const MockGH = require("./mockgh");
const BASE = process.env.BASE || "http://localhost:8123/";
const OUT = process.env.OUT || "/tmp";
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const check = (ok, msg) => { console.log((ok ? "✓ " : "✗ ") + msg); if (!ok) fails++; };
function seedFrom(dir){ const o = {}; (function walk(d, pre){ for (const n of fs.readdirSync(d)){ if (n.startsWith(".")) continue; const f = path.join(d, n), st = fs.statSync(f); if (st.isDirectory()) walk(f, pre + n + "/"); else if (/\.md$/i.test(n)) o[(pre + n).normalize("NFC")] = fs.readFileSync(f, "utf8"); } })(dir, ""); return o; }
(async () => {
  const gh = new MockGH(); gh.seed(seedFrom(process.argv[2]));
  const schedPath = Object.keys(gh.headFiles()).find(p => /일정 목록\.md$/.test(p));
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1400, height: 900 } });
  await ctx.route("https://api.github.com/**", async route => { const q = route.request(); const r = gh.handle(q.method(), q.url(), q.postData() ? JSON.parse(q.postData()) : null); await route.fulfill({ status: r.status, contentType: "application/json", body: r.body, headers: { "access-control-allow-origin": "*" } }); });
  const page = await ctx.newPage(); const errs = [];
  page.on("pageerror", e => errs.push(e.message));
  await page.goto(BASE); await page.waitForSelector("#login:not([hidden])");
  await page.fill("#fOwner", "tester"); await page.fill("#fRepo", "worklog-data"); await page.fill("#fToken", "github_pat_TEST");
  await page.click("#loginForm button[type=submit]"); await page.waitForSelector("#app:not([hidden])", { timeout: 30000 }); await sleep(3500);
  const A = page.frames().find(f => f.url().includes("app.html"));
  // 지난 월요일 시작 매주 반복 일정 추가
  const start = await A.evaluate(() => { const t = todayDate(); const d = new Date(t); d.setDate(d.getDate() - 14); return ymd(d); });
  await A.click("#p-sched button:has-text('+ 추가')");
  check(await A.isVisible("#dlgRep"), "일정 추가 창에 반복 선택 보임");
  await A.fill("#dlgText", start + " 주간 회의 반복시험");
  await A.selectOption("#dlgRepSel", "매주");
  check(await A.isVisible("#dlgRepUntil"), "반복 고르면 끝나는 날 칸 보임");
  await page.screenshot({ path: OUT + "/r1-add.png" });
  await A.click("#dlgSave"); await sleep(5000);
  const txt = gh.headFiles()[schedPath];
  check(/\d{4}-\d{2}-\d{2}\(.\) 주간 회의 반복시험 🔁매주/.test(txt), "파일에 🔁매주로 저장");
  const info = await A.evaluate(() => {
    const t = todayDate();
    const it = parseSched(data.sched.lines).find(i => /반복시험/.test(i.text));
    return { text: it.text, rep: it.rep, next: nextOccOf(it, t), today: ymd(t), list: document.getElementById("p-sched").innerText.includes("🔁 매주") };
  });
  check(info.rep === "매주" && info.text.trim() === "주간 회의 반복시험", "반복 표시 분리: " + JSON.stringify(info));
  check(info.next >= info.today, "다음 날짜가 오늘 이후: " + info.next);
  check(info.list, "일정 목록에 🔁 매주 표시");
  const calDays = await A.evaluate(() => Object.keys(calEvents).filter(k => calEvents[k].some(i => /반복시험/.test(i.text))).length);
  check(calDays >= 4, "달력에 매주 여러 날 표시: " + calDays);
  // 편집: 매월 + 끝나는 날
  await A.evaluate(() => { const it = parseSched(data.sched.lines).find(i => /반복시험/.test(i.text)); editSched(it); });
  check(await A.evaluate(() => document.getElementById("dlgRepSel").value) === "매주", "편집 창에 기존 반복 값");
  check(!(await A.evaluate(() => document.getElementById("dlgText").value)).includes("🔁"), "편집 글에는 🔁 표시 없음");
  await A.selectOption("#dlgRepSel", "매월"); await A.fill("#dlgRepUntil", "2027-03-31");
  await A.click("#dlgSave"); await sleep(5000);
  check(/주간 회의 반복시험 🔁매월~2027-03-31/.test(gh.headFiles()[schedPath]), "매월·끝나는 날로 바뀜");
  // 반복 끄기
  await A.evaluate(() => { const it = parseSched(data.sched.lines).find(i => /반복시험/.test(i.text)); editSched(it); });
  await A.selectOption("#dlgRepSel", ""); await A.click("#dlgSave"); await sleep(5000);
  const after = gh.headFiles()[schedPath];
  check(/주간 회의 반복시험\s*$/m.test(after) && !/반복시험 🔁/.test(after), "반복 안 함으로 되돌림");
  // 계산 단위 시험
  const unit = await A.evaluate(() => {
    const r = [];
    const it = { date: "2026-01-31", rep: "매월", until: "" };
    r.push(occursOn(it, "2026-02-28"), occursOn(it, "2026-03-31"), !occursOn(it, "2026-03-30"));
    const y = { date: "2024-02-29", rep: "매년", until: "" };
    r.push(occursOn(y, "2025-02-28"), occursOn(y, "2028-02-29"));
    const w = { date: "2026-11-02", rep: "매주", until: "2026-11-20" };
    r.push(occursOn(w, "2026-11-16"), !occursOn(w, "2026-11-23"), !occursOn(w, "2026-10-26"));
    return r;
  });
  check(unit.every(Boolean), "매월 말일·윤년·끝나는 날 계산: " + unit.join(","));
  await page.screenshot({ path: OUT + "/r2-list.png" });
  check(!errs.length, "페이지 오류 없음 " + errs.join(" | "));
  console.log(fails ? `실패 ${fails}개` : "모두 통과");
  await browser.close(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
