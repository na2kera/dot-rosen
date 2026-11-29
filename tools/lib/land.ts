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

/**
 * 見つかった問題。ring は rings の番号、at は場所（経度・緯度）。
 * crossing は交差1か所につき1つで、with は相手の輪（同じ輪のこともある）。
 */
export type LandProblem = { ring: number; kind: "degenerate" | "orientation" | "crossing" | "nesting"; at: Pt; with?: number };

/**
 * 間引いた陸地が壊れていないか確かめる。rings[k] は orig[k] を間引いたもの（座標は 1/q 度の格子の上）。
 * - degenerate: 異なる点が3つ未満 / orientation: 面積の符号（向き）が元と違う
 * - crossing: 異なる線分が交差する（輪の中・輪どうし・外周と穴。端点での接触は数えない）。
 *   交差する2本がどちらも元の輪の辺そのまま（間引いても丸めても変わっていない）なら、元のデータにある交差なので数えない。
 *   同じ2本の組は1回だけ数え、at は交点
 * - nesting: 各輪の最初の点で、ほかの輪による回転数が元と違う（穴が外周の外に出る・外周が穴を飛び越すなど）。
 *   その点の回転数への寄与が変わった輪（原因の側）も nesting として返す
 * 交差があっても入れ子は調べる（調べられないのは degenerate と orientation の輪だけ）。
 */
export function findLandProblems(rings: readonly Pt[][], orig: readonly Pt[][], q: number, opts: LandCheckOptions = {}): LandProblem[] {
  const problems: LandProblem[] = [];
  const broken = new Set<number>();
  const once = new Set<string>();
  const report = (ring: number, kind: Exclude<LandProblem["kind"], "crossing">, at: Pt = rings[ring][0]) => {
    const key = `${kind}|${ring}`;
    if (once.has(key)) return;
    once.add(key);
    problems.push({ ring, kind, at });
  };
  const ids = opts.ids ?? rings.map((_, k) => k);
  const cache = opts.cache ?? new LandCheckCache();
  /** 元の輪 k の有向辺（丸めた頂点 → 次の頂点。同じ頂点を2回通る輪もあるので複数持つ） */
  const origEdges = (k: number): Map<number, number[]> => {
    let m = cache.edges.get(ids[k]);
    if (!m) {
      m = new Map();
      const r = orig[k];
      for (let i = 0; i < r.length; i++) {
        const a = packInt(Math.round(r[i][0] * q), Math.round(r[i][1] * q));
        const nx = r[(i + 1) % r.length];
        const b = packInt(Math.round(nx[0] * q), Math.round(nx[1] * q));
        let list = m.get(a);
        if (!list) m.set(a, (list = []));
        list.push(b);
      }
      cache.edges.set(ids[k], m);
    }
    return m;
  };
  /** 間引いた輪 k の辺 a→b（整数の座標）が、元の輪の辺そのままか */
  const isOrigEdge = (k: number, a: Pt, b: Pt): boolean => origEdges(k).get(packInt(a[0], a[1]))?.includes(packInt(b[0], b[1])) ?? false;

  // 整数の格子に直す（交差の判定を誤差なしで行うため）
  const ints = rings.map((r) => r.map((p) => [Math.round(p[0] * q), Math.round(p[1] * q)] as Pt));
  ints.forEach((r, k) => {
    const distinct = new Set(r.map((p) => `${p[0]},${p[1]}`));
    if (distinct.size < 3) {
      report(k, "degenerate");
      broken.add(k);
    } else if (Math.sign(ringAreaM2(rings[k])) !== Math.sign(ringAreaM2(orig[k])) || ringAreaM2(rings[k]) === 0) {
      report(k, "orientation");
      broken.add(k);
    }
  });

  // 線分の交差（格子に分けて近いものだけ比べる。格子をまたぐ組は1回だけ数える）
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
  const cross = (ax: number, ay: number, bx: number, by: number) => ax * by - ay * bx;
  const orient = (a: Pt, b: Pt, c: Pt) => Math.sign(cross(b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1]));
  const seenPairs = new Set<string>();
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
        if (!(orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0)) continue;
        const pair = rk < sk || (rk === sk && ri < si) ? `${rk},${ri}|${sk},${si}` : `${sk},${si}|${rk},${ri}`;
        if (seenPairs.has(pair)) continue;
        seenPairs.add(pair);
        if (isOrigEdge(rk, a, b) && isOrigEdge(sk, c, d)) continue;
        // 交点（ab 上の位置 t）
        const tt = cross(c[0] - a[0], c[1] - a[1], d[0] - c[0], d[1] - c[1]) / cross(b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]);
        problems.push({ ring: rk, with: sk, kind: "crossing", at: [(a[0] + (b[0] - a[0]) * tt) / q, (a[1] + (b[1] - a[1]) * tt) / q] });
      }
    }
  }

  // 入れ子の関係（ほかの輪による回転数）
  const boxes = rings.map((r) => bboxOf(r));
  const origBoxes = orig.map((r) => bboxOf(r));
  const inBox = (bb: BBoxT, p: Pt) => p[0] >= bb[0] && p[0] <= bb[2] && p[1] >= bb[1] && p[1] <= bb[3];
  /** 元の輪 j の、点 p での回転数（重いので覚えておく） */
  const origWindingOf = (j: number, p: Pt): number => {
    const key = `${ids[j]}|${p[0]},${p[1]}`;
    let w = cache.origWinding.get(key);
    if (w === undefined) {
      w = inBox(origBoxes[j], p) ? windingNumber([orig[j]], p) : 0;
      cache.origWinding.set(key, w);
    }
    return w;
  };
  const windingOf = (j: number, p: Pt): number => (inBox(boxes[j], p) ? windingNumber([rings[j]], p) : 0);
  rings.forEach((r, k) => {
    if (broken.has(k)) return;
    // 間引いた輪の最初の点は、元の輪の頂点（を丸めたもの）
    const p = r[0];
    const po = nearestVertex(orig[k], p);
    let now = 0;
    let before = 0;
    const touched: number[] = [];
    for (let j = 0; j < rings.length; j++) {
      if (j === k || (!inBox(boxes[j], p) && !inBox(origBoxes[j], po))) continue;
      touched.push(j);
      now += windingOf(j, p);
      before += origWindingOf(j, po);
    }
    if (now === before) return;
    report(k, "nesting", p);
    // 寄与が変わった輪（穴を飛び越した外周など）も直す対象にする
    for (const j of touched) if (windingOf(j, p) !== origWindingOf(j, po)) report(j, "nesting", p);
  });
  return problems;
}

/** 整数の座標の組を1つの数にする（|x|, |y| < 2^25。1/100000 度なら経度・緯度のどこでも入る。結果は 2^52 未満で誤差なし） */
const packInt = (x: number, y: number) => (x + 2 ** 25) * 2 ** 26 + (y + 2 ** 25);

/**
 * findLandProblems を何度も呼ぶときに使い回す計算結果。元の輪が変わらない間だけ使える。
 * 元の輪での回転数は重い（本州は数百万点）ので、やり直しのたびに計算しないようにする。
 */
export class LandCheckCache {
  readonly edges = new Map<number, Map<number, number[]>>();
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
