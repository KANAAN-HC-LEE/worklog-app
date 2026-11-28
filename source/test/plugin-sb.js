// Supabase 동기화 엔진 시험 (가짜 Supabase · 가짜 볼트)
globalThis.syncSkip = p => p.split("/").some(s => s.startsWith(".")) || p === "_동기화 충돌" || p.startsWith("_동기화 충돌/");
globalThis.nfc = s => s.normalize("NFC");
globalThis.SYNC_BACKUP_DIR = "_동기화 충돌";
globalThis.stampNow = () => "STAMP";
const { SbSync, md5hex } = require("../plugin/sbsync.js");
const MockSB = require("./mocksb.js");
let fails = 0; const check = (ok, msg) => { console.log((ok ? "✓ " : "✗ ") + msg); if (!ok) fails++; };
const enc = s => new TextEncoder().encode(s).buffer, dec = b => new TextDecoder().decode(b);

const sb = new MockSB();
const me = sb.addUser("boss@x.com", { status: "active", is_root: true });
const URL0 = "https://tidzulhmfcsupzxoxicd.supabase.co";
let clock = Date.parse("2026-11-28T00:00:00Z"), offline = false, answer = true, asked = 0;
const vault = new Map(); // path → {buf, mtime}
const put = (p, s, t) => vault.set(p, { buf: enc(s), mtime: t || (clock += 1000) });
const store = {};
const mk = () => new SbSync({
  cfg: () => ({ url: URL0, key: "pk" }),
  store: { get: k => store[k] === undefined ? undefined : JSON.parse(JSON.stringify(store[k])), set: (k, v) => { store[k] = v; } },
  http: async (method, url, body, headers) => {
    if (offline) throw new Error("offline");
    const h = {}; for (const [k, v] of Object.entries(headers || {})) h[k.toLowerCase()] = v;
    const r = sb.handle(method, url, h, body);
    return { status: r.status, json: r.body ? JSON.parse(r.body) : null };
  },
  io: {
    list: async () => [...vault].map(([path, v]) => ({ path, mtime: v.mtime, size: v.buf.byteLength })),
    read: async p => vault.get(p).buf,
    write: async (p, buf) => { vault.set(p, { buf, mtime: (clock += 1000) }); },
    remove: async p => { vault.delete(p); },
  },
  confirm: async () => { asked++; return answer; },
});
const S = mk();
const srv = p => sb.content(me)[p];
(async () => {
  // 시작: 서버에 웹앱 자료, 볼트에 옵시디언 자료 (일부 같고, 일부 다름)
  sb.serverEdit(me, "0. 메인/- 0 업무일지.md", () => "메인\n");
  sb.serverEdit(me, "메모/같음.md", () => "같은 내용\n");
  sb.serverEdit(me, "메모/웹만.md", () => "웹에서 만든 메모\n");
  sb.serverEdit(me, "메모/다름.md", () => "웹 쪽 내용\n");
  put("0. 메인/- 0 업무일지.md", "메인\n"); put("메모/같음.md", "같은 내용\n"); put("메모/옵만.md", "옵시디언 메모\n");
  put("사진/a.png", "\x89PNG"); put(".obsidian/app.json", "{}");
  clock = Date.parse("2026-11-29T00:00:00Z"); put("메모/다름.md", "옵시디언 쪽 내용 (더 최근)\n");
  // 연결 코드 없음
  try { await S.sync(); check(false, "연결 코드 없으면 오류"); } catch (e) { check(e.auth, "연결 코드 없으면 연결 코드를 넣으라는 오류"); }
  store.sbSess = { refresh: "r-" + me };
  let r = await S.sync();
  check(srv("메모/옵만.md") === "옵시디언 메모\n", "볼트에만 있던 메모가 서버로 올라감");
  check(dec(vault.get("메모/웹만.md").buf) === "웹에서 만든 메모\n", "서버에만 있던 메모가 볼트로 내려옴");
  check(srv("메모/다름.md") === "옵시디언 쪽 내용 (더 최근)\n" && r.conflicts.length === 1, "양쪽이 다르면 더 최근(옵시디언) 쪽을 남김");
  check(dec(vault.get("_동기화 충돌/STAMP/메모/다름 (웹앱).md").buf) === "웹 쪽 내용\n", "진 쪽(웹앱)은 _동기화 충돌 폴더에 보관");
  check(!srv("사진/a.png") && !srv(".obsidian/app.json"), "사진·.obsidian 은 올리지 않음");
  check(!Object.keys(sb.content(me)).some(p => p.startsWith("_동기화")), "충돌 보관 폴더는 올리지 않음");
  check(store.sbSess.refresh && store.sbSess.access, "로그인 갱신 후 새 코드 저장");
  // 옵시디언에서 고침 → 올라감
  put("메모/같음.md", "옵시디언에서 고침\n");
  r = await S.sync();
  check(srv("메모/같음.md") === "옵시디언에서 고침\n" && r.up === 1 && r.down === 0, "옵시디언에서 고친 것만 올라감");
  // 웹앱에서 고침 → 내려옴
  sb.serverEdit(me, "메모/웹만.md", () => "웹에서 고침\n");
  r = await S.sync();
  check(dec(vault.get("메모/웹만.md").buf) === "웹에서 고침\n" && r.down === 1 && r.up === 0, "웹앱에서 고친 것만 내려옴");
  // 웹앱에서 지움 → 볼트에서도 지움
  const sh = sb.files.get(sb.fileKey(me, "메모/웹만.md")).sha;
  sb.handle("POST", URL0 + "/rest/v1/rpc/delete_file", { authorization: "Bearer " + sb.jwt(me) }, { p_path: "메모/웹만.md", p_base: sh });
  await S.sync();
  check(!vault.has("메모/웹만.md"), "웹앱에서 지운 파일은 볼트에서도 지움");
  // 볼트에서 지움 → 서버 휴지통
  vault.delete("메모/옵만.md");
  await S.sync();
  check(srv("메모/옵만.md") === undefined && sb.files.get(sb.fileKey(me, "메모/옵만.md")).deleted_at, "볼트에서 지운 파일은 서버 휴지통으로");
  // 양쪽 동시에 고침 → 최근 쪽(웹앱)
  put("메모/같음.md", "옵시디언 수정 A\n");
  sb.t = clock + 60000; sb.serverEdit(me, "메모/같음.md", () => "웹 수정 B (더 최근)\n");
  r = await S.sync();
  check(dec(vault.get("메모/같음.md").buf) === "웹 수정 B (더 최근)\n" && srv("메모/같음.md") === "웹 수정 B (더 최근)\n", "양쪽 고침 → 더 최근 웹앱 쪽");
  check(dec(vault.get("_동기화 충돌/STAMP/메모/같음 (옵시디언).md").buf) === "옵시디언 수정 A\n", "진 쪽(옵시디언)도 보관");
  // 많이 지우면 먼저 묻고, 취소하면 다시 살림
  for (let i = 0; i < 12; i++) put(`메모/많이${i}.md`, "x" + i);
  await S.sync();
  for (let i = 0; i < 12; i++) vault.delete(`메모/많이${i}.md`);
  answer = false; await S.sync();
  check(asked === 1 && vault.has("메모/많이3.md") && srv("메모/많이3.md") === "x3", "12개를 지우려 하면 묻고, 취소하면 다시 살림");
  // 오프라인
  put("메모/오프라인.md", "나중에 올라감\n"); offline = true;
  try { await S.sync(); check(false, "오프라인 오류"); } catch (e) { check(!e.status, "오프라인이면 오류(상태 없음)"); }
  offline = false; await S.sync();
  check(srv("메모/오프라인.md") === "나중에 올라감\n", "다시 연결되면 올라감");
  // 연결 코드 만료
  store.sbSess = { refresh: "r-bad", access: null };
  try { await S.sync(); check(false, "만료 오류"); } catch (e) { check(e.auth && /만료/.test(e.message), "연결 코드가 만료되면 새 코드를 받으라는 오류"); }
  console.log(fails ? `실패 ${fails}개` : "모두 통과");
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
