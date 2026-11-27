/* 줄 단위 diff 와 3-way 병합 (외부 라이브러리 없음) */
(function (G) {
  "use strict";

  /* a, b: 문자열 배열 → hunks [{bs, be, lines}] : a[bs:be) 를 lines 로 바꾸면 b 가 된다 */
  function diffLines(a, b) {
    let pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    let suf = 0;
    while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
    const A = a.slice(pre, a.length - suf), B = b.slice(pre, b.length - suf);
    const ops = myers(A, B); // [[type, ai, bi]] type: "=", "-", "+"
    const hunks = [];
    let cur = null;
    for (const [t, ai, bi] of ops) {
      if (t === "=") { if (cur) { hunks.push(cur); cur = null; } continue; }
      if (!cur) cur = { bs: ai + pre, be: ai + pre, lines: [] };
      if (t === "-") cur.be = ai + pre + 1;
      else cur.lines.push(B[bi]);
    }
    if (cur) hunks.push(cur);
    return hunks;
  }

  function myers(A, B) {
    const N = A.length, M = B.length, MAX = N + M;
    if (N === 0) return B.map((_, j) => ["+", 0, j]);
    if (M === 0) return A.map((_, i) => ["-", i, 0]);
    const ids = new Map(); const id = s => { let v = ids.get(s); if (v === undefined) { v = ids.size; ids.set(s, v); } return v; };
    const a = Int32Array.from(A, id), b = Int32Array.from(B, id);
    const off = MAX + 1, V = new Int32Array(2 * MAX + 3), trace = [];
    let found = -1;
    for (let d = 0; d <= MAX; d++) {
      trace.push(V.slice());
      for (let k = -d; k <= d; k += 2) {
        let x = (k === -d || (k !== d && V[off + k - 1] < V[off + k + 1])) ? V[off + k + 1] : V[off + k - 1] + 1;
        let y = x - k;
        while (x < N && y < M && a[x] === b[y]) { x++; y++; }
        V[off + k] = x;
        if (x >= N && y >= M) { found = d; break; }
      }
      if (found >= 0) break;
    }
    // 역추적
    const out = [];
    let x = N, y = M;
    for (let d = found; d > 0; d--) {
      const Vp = trace[d], k = x - y;
      const prevK = (k === -d || (k !== d && Vp[off + k - 1] < Vp[off + k + 1])) ? k + 1 : k - 1;
      const px = Vp[off + prevK], py = px - prevK;
      while (x > px && y > py) { x--; y--; out.push(["=", x, y]); }
      if (x === px) { y--; out.push(["+", x, y]); } else { x--; out.push(["-", x, y]); }
    }
    while (x > 0 && y > 0) { x--; y--; out.push(["=", x, y]); }
    return out.reverse();
  }

  /* 3-way 병합. 결과: { lines, conflicts: [{at, remote:[...], add:[...], del:[...]}] }
     충돌 구역은 결과에 원격(깃허브) 내용으로 들어가 있고, at 은 그 시작 위치. */
  function merge3(base, local, remote) {
    const L = diffLines(base, local).map(h => ({ ...h, side: "L" }));
    const R = diffLines(base, remote).map(h => ({ ...h, side: "R" }));
    const all = [...L, ...R].sort((x, y) => x.bs - y.bs || x.be - y.be);
    // 겹치는 hunk 끼리 묶기
    const groups = [];
    for (const h of all) {
      const g = groups[groups.length - 1];
      if (g && (h.bs < g.be || (h.bs === h.be && g.hs.some(x => x.bs === x.be && x.bs === h.bs)))) {
        g.hs.push(h); g.be = Math.max(g.be, h.be);
      } else groups.push({ bs: h.bs, be: h.be, hs: [h] });
    }
    const out = [], conflicts = [];
    let pos = 0;
    const apply = (hs, s, e) => { // base[s:e) 에 hs 적용
      const r = []; let p = s;
      for (const h of hs.slice().sort((x, y) => x.bs - y.bs)) { while (p < h.bs) r.push(base[p++]); r.push(...h.lines); p = h.be; }
      while (p < e) r.push(base[p++]);
      return r;
    };
    for (const g of groups) {
      while (pos < g.bs) out.push(base[pos++]);
      const ls = g.hs.filter(h => h.side === "L"), rs = g.hs.filter(h => h.side === "R");
      const lv = apply(ls, g.bs, g.be), rv = apply(rs, g.bs, g.be);
      if (!ls.length) out.push(...rv);
      else if (!rs.length) out.push(...lv);
      else if (lv.join("\n") === rv.join("\n")) out.push(...lv);
      else if (g.hs.every(h => h.bs === h.be)) out.push(...rv, ...lv.filter(x => !rv.includes(x))); // 양쪽 모두 추가만 → 둘 다 살림
      else {
        const add = lv.filter(x => !rv.includes(x));   // 내 기기에만 있는 줄 → 살릴지 고름
        const del = rv.filter(x => !lv.includes(x));   // 깃허브에만 있는 줄 → 내 기기처럼 지울지 고름
        if (add.length || del.length) conflicts.push({ at: out.length, len: rv.length, remote: rv.slice(), add, del });
        out.push(...rv);
      }
      pos = g.be;
    }
    while (pos < base.length) out.push(base[pos++]);
    return { lines: out, conflicts };
  }

  /* 사용자가 고른 항목을 원격 결과에 반영 */
  function resolveConflicts(lines, conflicts, pick) {
    const out = lines.slice();
    for (let i = conflicts.length - 1; i >= 0; i--) {
      const c = conflicts[i], p = pick[i] || { add: [], del: [] };
      const region = out.slice(c.at, c.at + c.len);
      let insertAt = -1;
      c.del.forEach((d, j) => { if (!p.del[j]) return; const k = region.indexOf(d); if (k >= 0) { region.splice(k, 1); if (insertAt < 0) insertAt = k; } });
      const adds = c.add.filter((_, j) => p.add[j]);
      if (insertAt < 0) insertAt = region.length;
      region.splice(insertAt, 0, ...adds);
      out.splice(c.at, c.len, ...region);
    }
    return out;
  }

  G.WLDiff = { diffLines, merge3, resolveConflicts };
})(typeof window !== "undefined" ? window : globalThis);
