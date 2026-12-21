// 깃허브 API 흉내 (테스트용): refs / commits / trees / blobs / contents 만
const crypto = require("crypto");
class MockGH {
  constructor() { this.blobs = new Map(); this.trees = new Map(); this.commits = new Map(); this.ref = null; this.down = false; this.calls = []; }
  blob(buf) { const sha = crypto.createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex"); this.blobs.set(sha, buf); return sha; }
  mkTree(map) { const sha = crypto.createHash("sha1").update(JSON.stringify([...map].sort())).digest("hex"); this.trees.set(sha, new Map(map)); return sha; }
  mkCommit(tree, parents, message) { const sha = crypto.createHash("sha1").update(String(tree) + parents.join() + message + Math.random()).digest("hex"); this.commits.set(sha, { tree, parents, message, date: new Date(this.clock || Date.now()).toISOString() }); return sha; }
  seed(files) { const m = new Map(); for (const [p, c] of Object.entries(files)) m.set(p, this.blob(Buffer.from(c))); this.ref = this.mkCommit(this.mkTree(m), [], "seed"); }
  headFiles() { const t = this.trees.get(this.commits.get(this.ref).tree); const o = {}; for (const [p, s] of t) o[p] = this.blobs.get(s).toString(); return o; }
  remoteEdit(path, fn, msg = "remote") { const t = new Map(this.trees.get(this.commits.get(this.ref).tree)); const cur = t.has(path) ? this.blobs.get(t.get(path)).toString() : ""; const nx = fn(cur); if (nx == null) t.delete(path); else t.set(path, this.blob(Buffer.from(nx))); this.ref = this.mkCommit(this.mkTree(t), [this.ref], msg); }
  handle(method, url, body) {
    const u = new URL(url), p = decodeURIComponent(u.pathname);
    this.calls.push(method + " " + p);
    const j = (status, data) => ({ status, body: JSON.stringify(data) });
    let m;
    if ((m = p.match(/^\/repos\/[^/]+\/[^/]+$/))) return j(200, { default_branch: "main", permissions: { push: true } });
    if ((m = p.match(/\/git\/ref\/heads\/(.+)$/))) return this.ref ? j(200, { object: { sha: this.ref } }) : j(409, { message: "Git Repository is empty." });
    if ((m = p.match(/\/contents\/(.+)$/)) && method === "PUT") { const t = new Map(); t.set(m[1], this.blob(Buffer.from(body.content, "base64"))); this.ref = this.mkCommit(this.mkTree(t), [], body.message); return j(201, {}); }
    if (p.match(/\/repos\/[^/]+\/[^/]+\/commits$/) && method === "GET") {
      const path = u.searchParams.get("path"), per = +(u.searchParams.get("per_page") || 30); let sha = u.searchParams.get("sha") || this.ref; const out = [];
      while (sha && out.length < per) { const c = this.commits.get(sha), cur = this.trees.get(c.tree).get(path), par = c.parents[0] ? this.trees.get(this.commits.get(c.parents[0]).tree).get(path) : undefined;
        if (cur !== par) out.push({ sha, commit: { message: c.message, committer: { date: c.date }, author: { date: c.date } } }); sha = c.parents[0]; }
      return j(200, out);
    }
    if ((m = p.match(/\/contents\/(.+)$/)) && method === "GET") { const c = this.commits.get(u.searchParams.get("ref") || this.ref), b = c && this.trees.get(c.tree).get(m[1]); return b ? j(200, { sha: b, path: m[1] }) : j(404, { message: "Not Found" }); }
    if ((m = p.match(/\/git\/commits\/([0-9a-f]+)$/))) { const c = this.commits.get(m[1]); return c ? j(200, { sha: m[1], tree: { sha: c.tree }, message: c.message }) : j(404, { message: "nf" }); }
    if ((m = p.match(/\/git\/commits$/)) && method === "POST") return j(201, { sha: this.mkCommit(body.tree, body.parents, body.message) });
    if ((m = p.match(/\/git\/trees\/([0-9a-f]+)$/))) { const t = this.trees.get(m[1]); return j(200, { sha: m[1], tree: [...t].map(([path, sha]) => ({ path, sha, type: "blob", mode: "100644", size: this.blobs.get(sha).length })), truncated: false }); }
    if ((m = p.match(/\/git\/trees$/)) && method === "POST") {
      const t = new Map(body.base_tree ? this.trees.get(body.base_tree) : []);
      for (const e of body.tree) { if (e.sha === null) t.delete(e.path); else if (e.content != null) t.set(e.path, this.blob(Buffer.from(e.content))); else t.set(e.path, e.sha); }
      return j(201, { sha: this.mkTree(t) });
    }
    if ((m = p.match(/\/git\/blobs\/([0-9a-f]+)$/))) { const b = this.blobs.get(m[1]); return j(200, { content: b.toString("base64"), encoding: "base64" }); }
    if ((m = p.match(/\/git\/blobs$/)) && method === "POST") return j(201, { sha: this.blob(Buffer.from(body.content, "base64")) });
    if ((m = p.match(/\/git\/refs\/heads\/(.+)$/)) && method === "PATCH") {
      const c = this.commits.get(body.sha);
      if (!c.parents.includes(this.ref)) return j(422, { message: "Update is not a fast forward" });
      this.ref = body.sha; return j(200, { object: { sha: body.sha } });
    }
    return j(404, { message: "unmocked " + method + " " + p });
  }
}
module.exports = MockGH;
