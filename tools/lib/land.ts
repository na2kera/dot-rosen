// 陸地（市区町村ポリゴンの外周）を組み立て、場所によって細かさを変えて間引き、壊れていないか確かめる（tools 専用）。
import { bboxOf, ringAreaM2, simplifyLine, simplifyRing, windingNumber, type BBoxT, type Pt } from "./geo.ts";

/** 向きつきの辺 [始点, 終点] */
export type Edge = readonly [Pt, Pt];

const keyOf = (p: Pt) => `${p[0]},${p[1]}`;

/** 輪の辺を、外周は反時計回り・穴は時計回りにそろえて出す（rings[0] が外周、残りが穴） */
export function* polygonEdges(rings: Pt[][]): Generator<Edge> {
  for (let ri = 0; ri < rings.length; ri++) {
    let ring = rings[ri];
    const ccw = ringAreaM2(ring) > 0;
    if ((ri === 0) !== ccw) ring = [...ring].reverse();
    const n = ring.length;
    const last = ring[0][0] === ring[n - 1][0] && ring[0][1] === ring[n - 1][1] ? n - 1 : n;
    for (let i = 0; i < last; i++) yield [ring[i], ring[(i + 1) % last]];
  }
}

/**
 * 逆向きに2回出る辺（隣り合うポリゴンの境界）を消し、残った辺を返す。
 * 隣り合うポリゴンは境界の頂点を共有しているので、外周（海岸線など）だけが残る。
 */
export function cancelEdges(edges: Iterable<Edge>): Edge[] {
  const m = new Map<string, { e: Edge; c: number }>();
  for (const e of edges) {
    const ka = keyOf(e[0]);
    const kb = keyOf(e[1]);
    if (ka === kb) continue;
    const revKey = `${kb}|${ka}`;
    const rev = m.get(revKey);
    if (rev) {
      if (--rev.c === 0) m.delete(revKey);
      continue;
    }
    const fwdKey = `${ka}|${kb}`;
    const fwd = m.get(fwdKey);
    if (fwd) fwd.c++;
    else m.set(fwdKey, { e, c: 1 });
  }
  const out: Edge[] = [];
  for (const { e, c } of m.values()) for (let i = 0; i < c; i++) out.push(e);
  return out;
}

/** 辺をつないで輪にする。閉じなかったものの数も返す */
export function edgesToRings(edges: readonly Edge[]): { rings: Pt[][]; open: number } {
  const next = new Map<string, Pt[]>();
  const pts = new Map<string, Pt>();
  for (const [a, b] of edges) {
    const ka = keyOf(a);
    pts.set(ka, a);
    let list = next.get(ka);
    if (!list) next.set(ka, (list = []));
    list.push(b);
  }
  const rings: Pt[][] = [];
  let open = 0;
  for (const start of [...next.keys()]) {
    for (;;) {
      const list = next.get(start);
      if (!list || list.length === 0) break;
      const ring: Pt[] = [pts.get(start)!];
      let cur = start;
      for (;;) {
        const l = next.get(cur);
        if (!l || l.length === 0) {
          open++;
          break;
        }
        const nx = l.pop()!;
        const kn = keyOf(nx);
        if (kn === start) break;
        ring.push(nx);
        cur = kn;
      }
      rings.push(ring);
    }
  }
  return { rings, open };
}

/**
 * 頂点ごとに許容誤差（メートル）を変えて輪を間引く。tol[i] は頂点 i の許容誤差。
 * 全部の頂点が同じなら simplifyRing。混ざっているときは、切り替わる頂点から始めて、同じ許容誤差が続く区間ごとに
 * simplifyLine で間引いてつなぐ（区間の両端の頂点は残す）。3点未満になったら null。
 */
export function simplifyRingTol(ring: Pt[], tol: ArrayLike<number>): Pt[] | null {
  let pts = ring;
  let n = pts.length;
  if (n > 1 && pts[0][0] === pts[n - 1][0] && pts[0][1] === pts[n - 1][1]) {
    pts = pts.slice(0, -1);
    n--;
  }
  if (n < 3) return null;
  let start = -1;
  for (let i = 0; i < n; i++) {
    if (tol[i] !== tol[(i - 1 + n) % n]) {
      start = i;
      break;
    }
  }
  if (start < 0) return simplifyRing(pts, tol[0]);
  const out: Pt[] = [];
  let i = start;
  do {
    const t = tol[i];
    const run: Pt[] = [pts[i]];
    let j = (i + 1) % n;
    while (j !== start && tol[j] === t) {
      run.push(pts[j]);
      j = (j + 1) % n;
    }
    // 区間の終わりの点（次の区間の始め）までを1本の線として間引く
    run.push(pts[j]);
    const s = simplifyLine(run, t);
    for (let k = 0; k < s.length - 1; k++) out.push(s[k]);
    i = j;
  } while (i !== start);
  return out.length >= 3 ? out : null;
}

/** fine[i] が真の頂点は fineTolM、それ以外は coarseTolM で間引く（simplifyRingTol の簡単な形） */
export function simplifyRingVar(ring: Pt[], fine: readonly boolean[], fineTolM: number, coarseTolM: number): Pt[] | null {
  return simplifyRingTol(
    ring,
    fine.map((f) => (f ? fineTolM : coarseTolM)),
  );
}

/** 1/q 度の格子に丸め、続けて同じ点と、最後の点が最初と同じものを除く */
export function quantizeRing(ring: readonly Pt[], q: number): Pt[] {
  const out: Pt[] = [];
  for (const p of ring) {
    const x = Math.round(p[0] * q) / q;
    const y = Math.round(p[1] * q) / q;
    const prev = out[out.length - 1];
    if (prev && prev[0] === x && prev[1] === y) continue;
    out.push([x, y]);
  }
  while (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
  return out;
}

export type LandProblem = { ring: number; kind: "degenerate" | "orientation" | "crossing" | "nesting"; at: Pt };

/**
 * 間引いた陸地が壊れていないか確かめる。rings[k] は orig[k] を間引いたもの（座標は 1/q 度の格子の上）。
 * - 異なる点が3つ以上あり、面積の符号（向き）が元と同じ
 * - 異なる線分が交差しない（輪の中・輪どうし・外周と穴。端点での接触は数えない）。
 *   ただし、交差する2本がどちらも元の輪の辺そのまま（間引いても丸めても変わっていない）なら、元のデータにある交差なので数えない
 * - 各輪の最初の点で、ほかの輪による回転数が元と同じ（穴が外周の外に出る・外周が穴を飛び越すのを見つける）
 * 交差は場所ごとに全部返す（ほかの種類は輪ごとに1つ）。
 */
export function findLandProblems(rings: readonly Pt[][], orig: readonly Pt[][], q: number, opts: LandCheckOptions = {}): LandProblem[] {
  const problems: LandProblem[] = [];
  const bad = new Set<number>();
  const report = (ring: number, kind: LandProblem["kind"], at: Pt = rings[ring][0]) => {
    if (kind !== "crossing" && bad.has(ring)) return;
    bad.add(ring);
    problems.push({ ring, kind, at });
  };
  const ids = opts.ids ?? rings.map((_, k) => k);
  const cache = opts.cache ?? new LandCheckCache();
  /** 元の輪 k の、丸めた頂点 → 番号 */
  const origIndex = (k: number): Map<number, number> => {
    let m = cache.vertexIndex.get(ids[k]);
    if (!m) {
      m = new Map();
      const r = orig[k];
      for (let i = r.length - 1; i >= 0; i--) m.set(packInt(Math.round(r[i][0] * q), Math.round(r[i][1] * q)), i);
      cache.vertexIndex.set(ids[k], m);
    }
    return m;
  };
  /** 間引いた輪 k の辺 a→b が、元の輪の辺そのままか */
  const isOrigEdge = (k: number, a: Pt, b: Pt): boolean => {
    const i = origIndex(k).get(packInt(a[0], a[1]));
    if (i === undefined) return false;
    const r = orig[k];
    const nx = r[(i + 1) % r.length];
    return Math.round(nx[0] * q) === b[0] && Math.round(nx[1] * q) === b[1];
  };
  // 整数の格子に直す（交差の判定を誤差なしで行うため）
  const ints = rings.map((r) => r.map((p) => [Math.round(p[0] * q), Math.round(p[1] * q)] as Pt));
  ints.forEach((r, k) => {
    const distinct = new Set(r.map((p) => `${p[0]},${p[1]}`));
    if (distinct.size < 3) report(k, "degenerate");
    else if (Math.sign(ringAreaM2(rings[k])) !== Math.sign(ringAreaM2(orig[k])) || ringAreaM2(rings[k]) === 0) report(k, "orientation");
  });
  // 線分の交差（格子に分けて近いものだけ比べる）
  const CELL = Math.round(0.02 * q);
  const cells = new Map<string, number[]>();
  ints.forEach((r, k) => {
    const n = r.length;
    for (let i = 0; i < n; i++) {
      const a = r[i];
      const b = r[(i + 1) % n];
      const x0 = Math.floor(Math.min(a[0], b[0]) / CELL);
      const x1 = Math.floor(Math.max(a[0], b[0]) / CELL);
      const y0 = Math.floor(Math.min(a[1], b[1]) / CELL);
      const y1 = Math.floor(Math.max(a[1], b[1]) / CELL);
      for (let cx = x0; cx <= x1; cx++) {
        for (let cy = y0; cy <= y1; cy++) {
          const key = `${cx},${cy}`;
          let list = cells.get(key);
          if (!list) cells.set(key, (list = []));
          list.push(k, i);
        }
      }
    }
  });
  const orient = (a: Pt, b: Pt, c: Pt) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  for (const list of cells.values()) {
    for (let s = 0; s < list.length; s += 2) {
      const rk = list[s];
      const ri = list[s + 1];
      const r1 = ints[rk];
      const a = r1[ri];
      const b = r1[(ri + 1) % r1.length];
      for (let t = s + 2; t < list.length; t += 2) {
        const sk = list[t];
        const si = list[t + 1];
        const r2 = ints[sk];
        if (rk === sk) {
          const d = Math.abs(ri - si);
          if (d <= 1 || d === r1.length - 1) continue;
        }
        const c = r2[si];
        const d = r2[(si + 1) % r2.length];
        if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) {
          if (isOrigEdge(rk, a, b) && isOrigEdge(sk, c, d)) continue;
          const at: Pt = [a[0] / q, a[1] / q];
          report(rk, "crossing", at);
          report(sk, "crossing", at);
        }
      }
    }
  }
  // 入れ子の関係（ほかの輪による回転数）
  const boxes = rings.map((r) => bboxOf(r));
  const origBoxes = orig.map((r) => bboxOf(r));
  const inBox = (b: BBoxT, p: Pt) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
  const windingOthers = (set: readonly Pt[][], bbs: readonly BBoxT[], p: Pt, skip: number) => {
    let w = 0;
    for (let k = 0; k < set.length; k++) if (k !== skip && inBox(bbs[k], p)) w += windingNumber([set[k]], p);
    return w;
  };
  rings.forEach((r, k) => {
    if (bad.has(k)) return;
    // 間引いた輪の最初の点は、元の輪の頂点（を丸めたもの）
    const p = r[0];
    const key = `${ids[k]}|${p[0]},${p[1]}`;
    let wo = cache.origWinding.get(key);
    if (wo === undefined) {
      wo = windingOthers(orig, origBoxes, nearestVertex(orig[k], p), k);
      cache.origWinding.set(key, wo);
    }
    if (windingOthers(rings, boxes, p, k) !== wo) report(k, "nesting");
  });
  return problems;
}

/** 整数の座標の組を1つの数にする（|x| < 2^26、|y| < 2^26） */
const packInt = (x: number, y: number) => (x + 2 ** 26) * 2 ** 27 + (y + 2 ** 26);

/**
 * findLandProblems を何度も呼ぶときに使い回す計算結果。元の輪が変わらない間だけ使える。
 * 元の輪での回転数は重い（本州は数百万点）ので、やり直しのたびに計算しないようにする。
 */
export class LandCheckCache {
  readonly vertexIndex = new Map<number, Map<number, number>>();
  readonly origWinding = new Map<string, number>();
}

export type LandCheckOptions = {
  /** rings[k] の元の輪を表す、呼び出しをまたいで変わらない番号（cache の鍵に使う） */
  ids?: readonly number[];
  cache?: LandCheckCache;
};

function nearestVertex(ring: readonly Pt[], p: Pt): Pt {
  let best = ring[0];
  let bd = Infinity;
  for (const v of ring) {
    const d = (v[0] - p[0]) ** 2 + (v[1] - p[1]) ** 2;
    if (d < bd) {
      bd = d;
      best = v;
      if (d === 0) break;
    }
  }
  return best;
}
