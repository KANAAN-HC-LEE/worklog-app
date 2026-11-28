// 가짜 Supabase: 구글 로그인 돌려보내기, 토큰 갱신, files·profiles 조회, rpc 함수들 (1-schema.sql·3-sync.sql과 같은 규칙)
const crypto = require("crypto");
const b64u = o => Buffer.from(JSON.stringify(o)).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
class MockSB {
  constructor() { this.users = new Map(); this.files = new Map(); this.invites = new Map(); this.groups = []; this.gm = []; this.hist = []; this.down = false; this.calls = []; this.nextLogin = null; this.t = Date.parse("2026-11-28T00:00:00Z"); }
  now() { this.t += 1000; return new Date(this.t).toISOString(); }
  addUser(email, extra = {}) { const id = crypto.randomUUID(); this.users.set(id, { id, email, name: email.split("@")[0], status: "pending", manager_id: null, can_invite: false, is_root: false, ...extra }); return id; }
  byEmail(e) { return [...this.users.values()].find(u => u.email === e); }
  jwt(id) { return [b64u({ alg: "HS256" }), b64u({ sub: id, email: this.users.get(id).email, exp: Math.floor(Date.now() / 1000) + 3600 }), "sig"].join("."); }
  uidOf(h) { const a = (h.authorization || "").replace("Bearer ", ""); try { return JSON.parse(Buffer.from(a.split(".")[1], "base64").toString()).sub; } catch { return null; } }
  isUnder(target, boss) { if (target === boss) return false; const b = this.users.get(boss); if (b && b.is_root) return true; if (this.gm.some(m => m.user_id === target && (m.role === "member" ? this.manages(m.group_id, boss) : (this.grp(m.group_id).parent_id && this.manages(this.grp(m.group_id).parent_id, boss))))) return true; let cur = this.users.get(target), n = 0; while (cur && cur.manager_id && n++ < 50) { if (cur.manager_id === boss) return true; cur = this.users.get(cur.manager_id); } return false; }
  grp(id) { return this.groups.find(g => g.id === id); }
  manages(g, u) { const me = this.users.get(u); if (me && me.is_root && me.status === "active") return true; let c = this.grp(g), n = 0; while (c && n++ < 50) { if (this.gm.some(m => m.group_id === c.id && m.user_id === u && m.role === "manager")) return true; c = this.grp(c.parent_id); } return false; }
  admins(g, u) { const me = this.users.get(u); if (me && me.is_root) return true; const x = this.grp(g); return !!(x && x.parent_id && this.manages(x.parent_id, u)); }
  ensureGroup(uid) { let m = this.gm.find(m => m.user_id === uid && m.role === "manager"); if (m) return m.group_id; const u = this.users.get(uid); const id = crypto.randomUUID(); const boss = this.gm.find(x => x.user_id === u.manager_id && x.role === "manager"); this.groups.push({ id, name: u.name + " 팀", parent_id: boss ? boss.group_id : null }); this.gm.push({ group_id: id, user_id: uid, role: "manager" }); return id; }
  active(uid) { const u = this.users.get(uid); return u && u.status === "active"; }
  fileKey(o, p) { return o + "\u0000" + p; }
  ownFiles(uid) { return [...this.files.values()].filter(f => f.owner === uid); }
  content(uid) { const o = {}; for (const f of this.ownFiles(uid)) if (!f.deleted_at) o[f.path] = f.content; return o; }
  serverEdit(uid, path, fn) { const k = this.fileKey(uid, path), f = this.files.get(k); const c = fn(f ? f.content : ""); const t = this.now(); this.files.set(k, { owner: uid, path, content: c, sha: crypto.createHash("md5").update(c).digest("hex"), updated_at: t, deleted_at: null }); }
  keep(owner, path, content, deleted) { this.hist.push({ id: this.hist.length + 1, owner, path, content, size: content.length, deleted, saved_at: this.now() }); }
  handle(method, url, headers, body) {
    const u = new URL(url), p = u.pathname; this.calls.push(method + " " + p);
    const j = (status, data) => ({ status, body: JSON.stringify(data) });
    if (p === "/auth/v1/authorize") {
      const id = this.nextLogin; const back = u.searchParams.get("redirect_to");
      return { status: 302, headers: { location: `${back}#access_token=${this.jwt(id)}&refresh_token=r-${id}&expires_in=3600&token_type=bearer` } };
    }
    if (p === "/auth/v1/token") { const id = body.refresh_token.slice(2); return this.users.has(id) ? j(200, { access_token: this.jwt(id), refresh_token: "r-" + id, expires_in: 3600 }) : j(400, { error: "invalid_grant" }); }
    if (p === "/auth/v1/logout") return j(204, null);
    const uid = this.uidOf(headers); if (!uid || !this.users.has(uid)) return j(401, { message: "JWT expired" });
    const me = this.users.get(uid);
    if (p === "/rest/v1/profiles" && method === "PATCH") {
      const id = (u.searchParams.get("id") || "").replace("eq.", "");
      if (id !== uid) return j(200, []);
      for (const k of Object.keys(body)) { if (!["name", "lang"].includes(k)) return j(403, { message: "permission denied for table profiles" }); me[k] = body[k]; }
      return j(204, null);
    }
    if (p === "/rest/v1/profiles") {
      const id = (u.searchParams.get("id") || "").replace("eq.", "");
      const t = this.users.get(id);
      const ok = t && (id === uid || id === me.manager_id || (this.active(uid) && this.isUnder(id, uid)) || (me.is_root && me.status === "active"));
      return j(200, ok ? [t] : []);
    }
    if (p === "/rest/v1/files") {
      if (!this.active(uid)) return j(200, []);
      let rows = this.ownFiles(uid);
      const gt = u.searchParams.get("updated_at"); if (gt) rows = rows.filter(r => r.updated_at > gt.replace("gt.", ""));
      if (u.searchParams.get("deleted_at") === "is.null") rows = rows.filter(r => !r.deleted_at);
      const pe = u.searchParams.get("path"); if (pe) rows = rows.filter(r => r.path === pe.replace(/^eq\./, ""));
      rows.sort((a, b) => a.updated_at < b.updated_at ? -1 : a.updated_at > b.updated_at ? 1 : a.path < b.path ? -1 : 1);
      const off = +u.searchParams.get("offset") || 0, lim = +u.searchParams.get("limit") || 1000;
      return j(200, rows.slice(off, off + lim).map(({ owner, ...r }) => r));
    }
    if (p === "/rest/v1/file_history") {
      if (!this.active(uid)) return j(200, []);
      let rows = this.hist.filter(h => h.owner === uid);
      const id = u.searchParams.get("id"); if (id) rows = rows.filter(h => String(h.id) === id.replace("eq.", ""));
      rows = rows.slice().reverse();
      const sel = (u.searchParams.get("select") || "").split(",");
      return j(200, rows.map(r => Object.fromEntries(sel.map(k => [k, r[k]]))));
    }
    const m = p.match(/^\/rest\/v1\/rpc\/(\w+)$/); if (!m) return j(404, { message: "unmocked " + p });
    const fn = m[1], a = body || {};
    const err = msg => j(400, { message: msg });
    switch (fn) {
      case "put_file": {
        if (!this.active(uid)) return j(403, { message: "new row violates row-level security policy" });
        const k = this.fileKey(uid, a.p_path), cur = this.files.get(k), s = crypto.createHash("md5").update(a.p_content).digest("hex");
        if (cur && !cur.deleted_at && cur.sha !== a.p_base && cur.sha !== s) return j(200, { conflict: true, sha: cur.sha, content: cur.content });
        if (cur && !cur.deleted_at && cur.content.split("\n").some(l => l.trim() && !a.p_content.split("\n").includes(l))) this.keep(uid, a.p_path, cur.content, false);
        const t = this.now(); this.files.set(k, { owner: uid, path: a.p_path, content: a.p_content, sha: s, updated_at: t, deleted_at: null });
        return j(200, { ok: true, sha: s, updated_at: t });
      }
      case "delete_file": {
        const k = this.fileKey(uid, a.p_path), cur = this.files.get(k);
        if (!cur || cur.deleted_at) return j(200, { ok: true });
        if (cur.sha !== a.p_base) return j(200, { conflict: true, sha: cur.sha, content: cur.content });
        this.keep(uid, a.p_path, cur.content, true);
        const t = this.now(); cur.deleted_at = t; cur.updated_at = t; return j(200, { ok: true });
      }
      case "create_invite": { if (!(this.active(uid) && (me.can_invite || me.is_root))) return err("no permission"); const g = a.p_group || this.ensureGroup(uid); if (!this.manages(g, uid)) return err("no permission"); const c = crypto.randomBytes(8).toString("hex"); this.invites.set(c, { manager_id: uid, group_id: g, used_by: null }); return j(200, c); }
      case "claim_invite": { const i = this.invites.get(a.invite_code); if (!i || i.used_by) return err("invalid invite"); if (me.status !== "pending" || me.manager_id) return err("already placed"); me.manager_id = i.manager_id; i.used_by = uid; if (i.group_id) this.gm.push({ group_id: i.group_id, user_id: uid, role: "member" }); return j(200, null); }
      case "approve_member": { const t = this.users.get(a.member); if (!this.active(uid) || !t || t.status !== "pending" || !(me.is_root || this.gm.some(m => m.user_id === a.member && this.manages(m.group_id, uid)))) return err("not your pending member"); t.status = "active"; return j(200, null); }
      case "my_groups": {
        if (!this.active(uid)) return j(200, []);
        return j(200, this.groups.filter(g => this.manages(g.id, uid)).map(g => ({ ...g, can_admin: this.admins(g.id, uid), members: this.gm.filter(m => m.group_id === g.id).map(m => { const p = this.users.get(m.user_id); const fs = this.ownFiles(p.id).map(f => f.updated_at).sort(); return { id: p.id, name: p.name, role: m.role, status: p.status, can_invite: p.can_invite, last_saved: fs.length ? fs[fs.length - 1] : null }; }) })));
      }
      case "create_group": { if (a.p_parent ? !this.manages(a.p_parent, uid) : !me.is_root) return err("no permission"); const id = crypto.randomUUID(); this.groups.push({ id, name: a.p_name, parent_id: a.p_parent || null }); return j(200, id); }
      case "rename_group": { if (!this.manages(a.g, uid)) return err("no permission"); this.grp(a.g).name = a.p_name; return j(200, null); }
      case "move_group": { if (!this.admins(a.g, uid) || (a.new_parent ? !this.manages(a.new_parent, uid) : !me.is_root)) return err("no permission"); let c = this.grp(a.new_parent); while (c) { if (c.id === a.g) return err("loop"); c = this.grp(c.parent_id); } this.grp(a.g).parent_id = a.new_parent || null; return j(200, null); }
      case "delete_group": { if (!this.admins(a.g, uid)) return err("no permission"); if (this.gm.some(m => m.group_id === a.g) || this.groups.some(g => g.parent_id === a.g)) return err("not empty"); this.groups = this.groups.filter(g => g.id !== a.g); return j(200, null); }
      case "set_group_role": {
        const cur = this.gm.find(m => m.group_id === a.g && m.user_id === a.member);
        if ((a.p_role === "manager" || (cur && cur.role === "manager")) && !this.admins(a.g, uid)) return err("no permission");
        if (!this.manages(a.g, uid) || !(me.is_root || this.isUnder(a.member, uid))) return err("no permission");
        if (!a.p_role) { if (!cur) return j(200, null); if (!this.gm.some(m => m.user_id === a.member && m.group_id !== a.g)) return err("last group"); this.gm = this.gm.filter(m => m !== cur); }
        else if (cur) cur.role = a.p_role; else this.gm.push({ group_id: a.g, user_id: a.member, role: a.p_role });
        const t = this.users.get(a.member); if (!t.is_root) t.can_invite = this.gm.some(m => m.user_id === a.member && m.role === "manager"); return j(200, null);
      }
      case "restore_file": {
        const h = this.hist.find(x => x.id === a.p_id && x.owner === uid); if (!h) return err("not found");
        const k = this.fileKey(uid, h.path), cur = this.files.get(k);
        if (cur && !cur.deleted_at && cur.content !== h.content) this.keep(uid, h.path, cur.content, false);
        const t = this.now(); this.files.set(k, { owner: uid, path: h.path, content: h.content, sha: crypto.createHash("md5").update(h.content).digest("hex"), updated_at: t, deleted_at: null });
        return j(200, { ok: true });
      }
      case "set_member_status": { if (!(this.active(uid) && this.isUnder(a.member, uid))) return err("no permission"); const t = this.users.get(a.member); if (t.status !== "pending") t.status = a.new_status; return j(200, null); }
      case "set_can_invite": { if (!(this.active(uid) && this.isUnder(a.member, uid))) return err("no permission"); this.users.get(a.member).can_invite = a.allow; return j(200, null); }
      case "move_member": {
        if (!(this.active(uid) && this.manages(a.from_group, uid) && this.manages(a.to_group, uid))) return err("no permission");
        const m = this.gm.find(x => x.group_id === a.from_group && x.user_id === a.member && x.role === "member"); if (!m) return err("not member");
        if (this.gm.some(x => x.group_id === a.to_group && x.user_id === a.member)) this.gm = this.gm.filter(x => x !== m); else m.group_id = a.to_group;
        return j(200, null);
      }
      case "team_status": {
        if (!this.active(uid)) return j(200, []);
        const rows = [...this.users.values()].filter(t => this.isUnder(t.id, uid) || (me.is_root && t.id !== uid)).map(t => {
          const fs = this.ownFiles(t.id).map(f => f.updated_at).sort(); return { id: t.id, name: t.name, manager_id: t.manager_id, status: t.status, can_invite: t.can_invite, last_saved: fs.length ? fs[fs.length - 1] : null };
        });
        return j(200, rows);
      }
    }
    return j(404, { message: "unmocked rpc " + fn });
  }
  async route(ctx) {
    await ctx.route("https://tidzulhmfcsupzxoxicd.supabase.co/**", async route => {
      if (this.down) return route.abort("internetdisconnected");
      const req = route.request();
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" } });
      const r = this.handle(req.method(), req.url(), req.headers(), req.postData() ? JSON.parse(req.postData()) : null);
      await route.fulfill({ status: r.status, contentType: "application/json", body: r.body || "", headers: { "access-control-allow-origin": "*", ...(r.headers || {}) } });
    });
  }
}
module.exports = MockSB;
