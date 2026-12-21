// 옵시디언 플러그인 깃허브 동기화 엔진 시험 (node 에서, 가짜 볼트 + 가짜 깃허브)
const { GhSync, SYNC_BACKUP_DIR } = require("../plugin/sync.js");
const MockGH = require("./mockgh");
let fails = 0; const check = (ok, msg) => { console.log((ok ? "✓ " : "✗ ") + msg); if (!ok) fails++; };
const enc = s => new TextEncoder().encode(s).buffer, dec = b => new TextDecoder().decode(b);
let clock = 1_800_000_000_000;
class Vault {
  constructor(files){ this.f = new Map(); for (const [p, t] of Object.entries(files)) this.f.set(p, { buf: enc(t), mtime: clock }); this.trash = []; }
  async list(){ return [...this.f].map(([path, v]) => ({ path, mtime: v.mtime, size: v.buf.byteLength })); }
  async read(p){ return this.f.get(p).buf; }
  async write(p, buf){ this.f.set(p, { buf, mtime: (clock += 1000) }); }
  async remove(p){ this.trash.push(p); this.f.delete(p); }
  text(p){ const v = this.f.get(p); return v ? dec(v.buf) : undefined; }
  edit(p, t){ this.f.set(p, { buf: enc(t), mtime: (clock += 1000) }); }
}
function device(gh, vault, answers = [], extra = {}){
  const st = {};
  return new GhSync({
    http: async (method, url, body) => { const r = gh.handle(method, url, body); return { status: r.status, json: JSON.parse(r.body) }; },
    io: vault, store: { get: k => st[k], set: (k, v) => { st[k] = v; } },
    cfg: () => Object.assign({ owner: "t", repo: "worklog-data", branch: "main", token: "x" }, extra),
    confirm: async () => answers.length ? answers.shift() : true,
    now: () => new Date(clock),
  });
}
(async () => {
  const seed = { "0. 메인/- 0 업무일지.md": "업무일지\n", "0. 메인/업무일지 구성품/To-Do.md": "- 할 일 A\n", "메모/가.md": "가\n" };
  const gh = new MockGH(); gh.clock = clock; gh.seed(seed);
  const remote = p => { const f = gh.headFiles(); return f[p]; };
  // 1. 처음: 볼트가 깃허브와 같으면 아무것도 안 바뀜
  const V = new Vault({ ...seed, ".obsidian/plugins/x/data.json": "{\"token\":\"비밀\"}" });
  const A = device(gh, V);
  let r = await A.sync();
  check(r.up === 0 && r.down === 0 && !r.conflicts.length, "처음 연결: 같은 파일은 그대로 " + JSON.stringify(r));
  check(!Object.keys(gh.headFiles()).some(p => p.startsWith(".obsidian")), ".obsidian(토큰 들어 있는 설정)은 올리지 않음");
  // 2. 옵시디언에서 고침 → 깃허브
  V.edit("0. 메인/업무일지 구성품/To-Do.md", "- 할 일 A\n- 옵시디언에서 추가\n");
  V.edit("메모/새 메모.md", "새 메모\n");
  r = await A.sync();
  check(r.up === 2 && /옵시디언에서 추가/.test(remote("0. 메인/업무일지 구성품/To-Do.md")) && remote("메모/새 메모.md") === "새 메모\n", "옵시디언에서 고친 파일과 새 파일이 깃허브로 올라감");
  // 3. 웹앱에서 고침 → 볼트
  clock += 60000; gh.clock = clock;
  gh.remoteEdit("0. 메인/- 0 업무일지.md", t => t + "웹앱에서 추가\n", "웹앱");
  gh.remoteEdit("0. 메인/자료/자료 목록.md", () => "## HTML\n", "웹앱");
  r = await A.sync();
  check(r.down === 2 && /웹앱에서 추가/.test(V.text("0. 메인/- 0 업무일지.md")) && V.text("0. 메인/자료/자료 목록.md") === "## HTML\n", "웹앱에서 고친 파일이 볼트로 내려옴");
  r = await A.sync();
  check(r.up === 0 && r.down === 0, "내려받은 뒤 다시 올리지 않음 (되돌이 없음)");
  // 4. 지우기 양방향
  V.remove("메모/가.md"); V.trash.length = 0;
  r = await A.sync();
  check(r.delR === 1 && remote("메모/가.md") === undefined, "볼트에서 지운 파일은 깃허브에서도 지움");
  gh.remoteEdit("메모/새 메모.md", () => null, "웹앱 삭제");
  r = await A.sync();
  check(r.delL === 1 && V.text("메모/새 메모.md") === undefined && V.trash.includes("메모/새 메모.md"), "웹앱에서 지운 파일은 볼트 휴지통으로");
  // 5. 충돌: 웹앱이 더 최근
  V.edit("0. 메인/업무일지 구성품/To-Do.md", "- 옵시디언 버전\n");
  clock += 60000; gh.clock = clock;
  gh.remoteEdit("0. 메인/업무일지 구성품/To-Do.md", () => "- 웹앱 버전\n", "웹앱");
  r = await A.sync();
  const bk1 = [...V.f.keys()].find(p => p.startsWith(SYNC_BACKUP_DIR + "/") && p.endsWith("To-Do (옵시디언).md"));
  check(r.conflicts.length === 1 && r.conflicts[0].kept === "웹앱" && V.text("0. 메인/업무일지 구성품/To-Do.md") === "- 웹앱 버전\n" && bk1 && V.text(bk1) === "- 옵시디언 버전\n", "충돌: 더 최근인 웹앱 쪽을 남기고 옵시디언 쪽은 보관 " + bk1);
  check(!Object.keys(gh.headFiles()).some(p => p.startsWith(SYNC_BACKUP_DIR)), "보관 폴더는 깃허브에 올리지 않음");
  // 6. 충돌: 옵시디언이 더 최근
  gh.remoteEdit("0. 메인/- 0 업무일지.md", () => "웹앱 쪽\n", "웹앱");
  clock += 60000; V.edit("0. 메인/- 0 업무일지.md", "옵시디언 쪽 (나중)\n");
  r = await A.sync();
  const bk2 = [...V.f.keys()].find(p => p.endsWith("- 0 업무일지 (웹앱).md"));
  check(r.conflicts[0].kept === "옵시디언" && remote("0. 메인/- 0 업무일지.md") === "옵시디언 쪽 (나중)\n" && bk2 && V.text(bk2) === "웹앱 쪽\n", "충돌: 더 최근인 옵시디언 쪽을 올리고 웹앱 쪽은 보관");
  // 7. 다른 기기가 먼저 올려 밀린 경우 다시 시도
  const V2 = new Vault(Object.fromEntries(Object.entries(gh.headFiles())));
  const B = device(gh, V2); await B.sync();
  V2.edit("메모/B.md", "B 기기\n"); V.edit("메모/A.md", "A 기기\n");
  await B.sync();
  const orig = gh.handle.bind(gh); let raced = 0;
  gh.handle = (m, u, b) => { if (m === "PATCH" && !raced++) gh.remoteEdit("메모/C.md", () => "C 기기\n", "C 기기"); return orig(m, u, b); };
  r = await A.sync();
  gh.handle = orig;
  check(raced >= 2 && remote("메모/A.md") === "A 기기\n" && remote("메모/B.md") === "B 기기\n" && remote("메모/C.md") === "C 기기\n", "올리는 순간 다른 기기가 먼저 올려도 다시 시도해서 모두 남음");
  await A.sync();
  check(V.text("메모/B.md") === "B 기기\n", "다른 기기 파일이 이 볼트로 내려옴");
  // 8. 처음 켤 때 이미 달라져 있던 경우 (기준점 없음)
  gh.remoteEdit("메모/처음.md", () => "깃허브 쪽\n", "웹앱");
  const V3 = new Vault({ ...Object.fromEntries(Object.entries(gh.headFiles())), "메모/처음.md": "볼트 쪽\n", "메모/볼트에만.md": "볼트에만\n" });
  V3.f.get("메모/처음.md").mtime = 1; // 오래전에 고친 볼트 파일
  const C = device(gh, V3);
  r = await C.sync();
  check(V3.text("메모/처음.md") === "깃허브 쪽\n" && [...V3.f.keys()].some(p => p.endsWith("처음 (옵시디언).md")) && remote("메모/볼트에만.md") === "볼트에만\n", "처음 연결: 달라진 파일은 최근 쪽, 한쪽에만 있는 파일은 양쪽에 살림");
  // 9. 많이 지우려 하면 확인, 취소하면 되살림
  for (const p of Object.keys(gh.headFiles()).filter(p => p.startsWith("0. 메인/")).slice(0, 1)) {}
  for (let i = 0; i < 12; i++) gh.remoteEdit(`대량/${i}.md`, () => `${i}\n`, "웹앱");
  await A.sync();
  for (let i = 0; i < 12; i++) await V.remove(`대량/${i}.md`);
  const A2 = device(gh, V, [false]); A2.store.set("lastCommit", A.store.get("lastCommit")); A2.store.set("hashes", A.store.get("hashes"));
  r = await A2.sync();
  check(r.delR === 0 && remote("대량/3.md") === "3\n" && V.text("대량/3.md") === "3\n", "한꺼번에 12개 지우기는 물어보고, 취소하면 볼트에 되살림");
  // 10. 1.8.0 개인 저장소: 「0. 메인」 폴더만, PDF·HTML 포함
  {
    const P = new MockGH(); P.clock = clock; P.seed({ "README.md": "# obsidian-main\n" });
    const pr = p => P.headFiles()[p];
    const M = new Vault({ "0. 메인/- 0 업무일지.md": "본문\n", "0. 메인/자료/pdf/a.pdf": "%PDF", "0. 메인/자료/html/b.html": "<p>", "0-0. 업무일지/옛것.md": "옛\n", "카라비너 셋팅.md": "밖\n", "0. 메인/.비밀.md": "x" });
    const opt = { repo: "obsidian-main", folder: "0. 메인", docs: true };
    const D1 = device(P, M, [], opt);
    r = await D1.sync();
    const keys = Object.keys(P.headFiles()).sort();
    check(r.up === 3 && pr("0. 메인/- 0 업무일지.md") === "본문\n" && pr("0. 메인/자료/pdf/a.pdf") === "%PDF" && pr("0. 메인/자료/html/b.html") === "<p>", "개인 저장소: 「0. 메인」 아래 글·PDF·HTML을 올림 " + keys.join(","));
    check(!pr("0-0. 업무일지/옛것.md") && !pr("카라비너 셋팅.md") && !pr("0. 메인/.비밀.md"), "개인 저장소: 폴더 밖 파일과 점 파일은 올리지 않음");
    check(pr("README.md") === "# obsidian-main\n" && M.text("README.md") === undefined, "개인 저장소: 저장소의 폴더 밖 파일(README)은 볼트로 내려오지도 지워지지도 않음");
    // 다른 기기(새 볼트, 비어 있음) → 받기
    const N = new Vault({});
    const D2 = device(P, N, [], opt);
    r = await D2.sync();
    check(r.down === 3 && N.text("0. 메인/자료/pdf/a.pdf") === "%PDF" && N.f.size === 3, "새 볼트(다른 기기): 「0. 메인」만 내려받음");
    N.edit("0. 메인/- 0 업무일지.md", "아이폰에서 고침\n"); N.edit("밖.md", "밖\n");
    r = await D2.sync();
    check(r.up === 1 && pr("0. 메인/- 0 업무일지.md") === "아이폰에서 고침\n" && !pr("밖.md"), "다른 기기에서 고친 것만 올라감 (폴더 밖 새 파일은 무시)");
    r = await D1.sync();
    check(r.down === 1 && M.text("0. 메인/- 0 업무일지.md") === "아이폰에서 고침\n" && M.text("카라비너 셋팅.md") === "밖\n", "맥 볼트로 내려오고 폴더 밖 파일은 그대로");
    N.remove("0. 메인/자료/html/b.html");
    r = await D2.sync(); await D1.sync();
    check(!pr("0. 메인/자료/html/b.html") && M.text("0. 메인/자료/html/b.html") === undefined && M.text("0-0. 업무일지/옛것.md") === "옛\n", "지우기도 폴더 안에서만 양쪽으로");
    // docs 꺼짐이면 예전처럼 PDF·HTML 제외
    const { makeSkip } = require("../plugin/sync.js");
    const sk = makeSkip({ folder: "0. 메인" }), sk0 = makeSkip({});
    check(sk("0. 메인/a.pdf") && !sk("0. 메인/a.md") && sk("다른/a.md") && !sk0("다른/a.md") && sk0("x.html") && !sk("0. 메인/a.md".normalize("NFD")), "건너뛰기 규칙: 폴더·PDF 설정, 맥 NFD 이름도 폴더 안으로 봄");
  }
  // 11. 1.9.1: 다른 기기에서 지운 줄이 옛 내용 그대로 되살아나면 올리지 않음 (Siri.md 사례)
  {
    const P = new MockGH(); P.clock = clock;
    const S = "0. 메인/업무일지 구성품/Siri.md", OLD = "\n2026-01-01 09:00 예전 메모";
    P.seed({ [S]: OLD });
    const opt = { repo: "obsidian-main", folder: "0. 메인", docs: true };
    const pr = () => P.headFiles()[S];
    const MV = new Vault({ [S]: OLD }), IV = new Vault({ [S]: OLD });
    const Mac = device(P, MV, [], opt), Ipad = device(P, IV, [], opt);
    await Mac.sync(); await Ipad.sync();
    MV.edit(S, ""); Mac.store.set("edited", { [S]: clock });            // 맥에서 줄을 지움
    r = await Mac.sync();
    check(r.up === 1 && pr() === "" && !Object.keys(Mac.store.get("edited")).length, "맥에서 지운 내용이 올라가고 「고침」 표시는 비워짐");
    await Ipad.sync();
    check(IV.text(S) === "", "아이패드로 지운 내용이 내려감");
    clock += 60000; IV.edit(S, OLD);                                       // 아이클라우드·단축어가 옛 내용을 되살림 (사람이 고친 것 아님)
    r = await Ipad.sync();
    const bk = [...IV.f.keys()].find(p => p.endsWith("Siri (옛 내용).md"));
    check(r.up === 0 && r.stale.length === 1 && pr() === "" && IV.text(S) === "" && bk && IV.text(bk) === OLD, "되살아난 옛 내용은 올리지 않고 최신(지운) 내용으로 맞춤, 옛 내용은 보관 " + bk);
    // 사람이 직접 옛 모양으로 되돌린 경우(추가했다 지움 등)는 올림
    clock += 60000; IV.edit(S, OLD); Ipad.store.set("edited", { [S]: clock });
    r = await Ipad.sync();
    check(r.up === 1 && pr() === OLD, "이 기기에서 직접 고친 것이면 옛 내용과 같아도 올림");
    // 새 내용(단축어가 새 메모를 붙임)은 표시가 없어도 올림
    clock += 60000; IV.edit(S, OLD + "\n새 메모");
    r = await Ipad.sync();
    check(r.up === 1 && /새 메모/.test(pr()), "처음 보는 새 내용은 그대로 올림");
    // 기준점 없는 기기의 오래된 볼트(최근 시각)도 옛 내용이면 깃허브 쪽을 남김
    const OV = new Vault({ [S]: OLD }); OV.f.get(S).mtime = clock + 999999;
    const Old = device(P, OV, [], opt);
    r = await Old.sync();
    check(r.stale.length === 1 && OV.text(S) === pr() && /새 메모/.test(pr()), "기준점 없는 기기: 파일 시각이 최근이어도 옛 내용이면 올리지 않음");
  }
  console.log(fails ? `실패 ${fails}개` : "모두 통과");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
