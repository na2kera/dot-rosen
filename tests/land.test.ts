// 陸地を組み立てる・間引く・確かめる処理（tools/lib/land.ts）の試験。
import { describe, expect, it } from "vitest";
import type { Pt } from "../tools/lib/geo.ts";
import { cancelEdges, edgesToRings, findLandProblems, polygonEdges, quantizeRing, simplifyRingVar } from "../tools/lib/land.ts";

const Q = 100_000;
/** 経度・緯度 0.001 度（約 100m）単位で書いた点 */
const P = (x: number, y: number): Pt => [139 + x * 0.001, 35 + y * 0.001];
const square = (x0: number, y0: number, x1: number, y1: number): Pt[] => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];

describe("陸地の外周", () => {
  it("隣り合う四角の境界が消えて、外周だけの輪になる", () => {
    const a = square(0, 0, 10, 10);
    const b = [P(10, 0), P(20, 0), P(20, 10), P(10, 10)];
    const left = cancelEdges([...polygonEdges([a]), ...polygonEdges([b])]);
    const { rings, open } = edgesToRings(left);
    expect(open).toBe(0);
    expect(rings.length).toBe(1);
    expect(rings[0].length).toBe(6);
  });

  it("閉じない辺列は数える", () => {
    const { open } = edgesToRings([[P(0, 0), P(1, 0)]]);
    expect(open).toBe(1);
  });
});

describe("場所によって細かさを変える間引き", () => {
  // 東西に長い輪。北側の辺に小さなでこぼこ（約 20m）がある
  const ring: Pt[] = [P(0, 0), P(100, 0), P(100, 10)];
  for (let x = 99; x >= 1; x--) ring.push([139 + x * 0.001, 35 + 0.01 + (x % 2 ? 0.0002 : 0)]);
  ring.push(P(0, 10));

  it("全部が同じ細かさなら、その許容誤差で間引く", () => {
    const fine = simplifyRingVar(ring, ring.map(() => true), 15, 40)!;
    const coarse = simplifyRingVar(ring, ring.map(() => false), 15, 40)!;
    expect(fine.length).toBeGreaterThan(90);
    // 輪を二分する点（始点から最も遠い点）は残るので、四隅＋1点まで
    expect(coarse.length).toBeLessThanOrEqual(6);
  });

  it("細かい区間だけでこぼこが残り、区間の両端の点は残る", () => {
    const flags = ring.map((p) => p[0] < 139.05);
    const out = simplifyRingVar(ring, flags, 15, 40)!;
    const bumps = out.filter((p) => p[1] > 35.01 + 1e-9);
    expect(bumps.length).toBeGreaterThan(20);
    expect(bumps.every((p) => p[0] < 139.05)).toBe(true);
    // 切り替わる点（細かい区間の始まり）は残す
    const first = ring.findIndex((_p, i) => flags[i] && !flags[(i - 1 + ring.length) % ring.length]);
    expect(out).toContainEqual(ring[first]);
  });

  it("配列の終わりから始めにまたがる区間も正しく扱う", () => {
    // 細かい区間が配列の最後と最初にまたがる（始点 P(0,0) は細かい側）
    const flags = ring.map((p) => p[0] < 139.02 || p[0] > 139.098);
    const out = simplifyRingVar(ring, flags, 15, 40)!;
    expect(out.length).toBeGreaterThanOrEqual(4);
    // 点の並びが元の輪の順のまま（同じ点を2回出さない）
    const keys = out.map((p) => `${p[0]},${p[1]}`);
    expect(new Set(keys).size).toBe(keys.length);
    const order = out.map((p) => ring.findIndex((q) => q[0] === p[0] && q[1] === p[1]));
    expect(order.every((i) => i >= 0)).toBe(true);
    const start = order.indexOf(Math.min(...order));
    const rotated = [...order.slice(start), ...order.slice(0, start)];
    expect(rotated).toEqual([...rotated].sort((a, b) => a - b));
  });
});

describe("間引いた陸地の検査", () => {
  const q = (r: Pt[]) => quantizeRing(r, Q);

  it("壊れていない陸地では何も見つからない", () => {
    const outer = square(0, 0, 10, 10);
    const hole = [...square(3, 3, 6, 6)].reverse();
    expect(findLandProblems([q(outer), q(hole)], [outer, hole], Q)).toEqual([]);
  });

  it("間引いてできた輪どうしの交差を見つける", () => {
    // 元は交わらない2つの輪。a の角の点 (10,10) の手前に切り欠きがあり、b はそこに入り込んでいる
    const a = [P(0, 0), P(10, 0), P(10, 8), P(8, 8), P(8, 10), P(0, 10)];
    const b = square(9, 9, 15, 15);
    // a を間引いて切り欠きの点を落とした（四角になって b と交わる）
    const aSimplified = square(0, 0, 10, 10);
    const found = findLandProblems([q(aSimplified), q(b)], [a, b], Q);
    const crossings = found.filter((p) => p.kind === "crossing");
    // b の辺が a の上の辺と右の辺を1回ずつ横切る。同じ線分の組は格子をまたいでも1回だけ数える
    expect(crossings.length).toBe(2);
    expect(crossings.every((p) => new Set([p.ring, p.with]).size === 2)).toBe(true);
    // 場所は交点（a の角のまわり）
    for (const c of crossings) {
      expect(Math.abs(c.at[0] - 139.01) < 1e-9 || Math.abs(c.at[1] - 35.01) < 1e-9).toBe(true);
    }
    // 交差があっても入れ子は調べる: b の始点 (9,9) は元は a の外（切り欠きの中）、今は a の内側
    const nesting = found.filter((p) => p.kind === "nesting").map((p) => p.ring);
    expect(nesting).toContain(1);
    // 原因の側（a）も直す対象に入る
    expect(nesting).toContain(0);
  });

  it("格子をまたぐ斜めの長い線分の交差も、総当たりで数えたのと同じ数だけ数える", () => {
    // 元は交わらない2つの細長い輪を、間引いて交わるようにした（長い線分が多くの格子にかかる）
    const a = [P(0, 0), P(200, 200), P(200, 201)];
    const aOrig = [P(0, 0), P(100, 99), P(200, 200), P(200, 201)];
    const b = [P(0, 200), P(200, 0), P(201, 0)];
    const bOrig = [P(0, 200), P(99, 100), P(200, 0), P(201, 0)];
    const rings = [q(a), q(b)];
    const found = findLandProblems(rings, [aOrig, bOrig], Q).filter((p) => p.kind === "crossing");
    // 総当たり（輪どうしの線分の組で、内側で交わるもの）
    const segs = (r: Pt[]) => r.map((p, i) => [p, r[(i + 1) % r.length]] as const);
    const o = (p: Pt, q1: Pt, r: Pt) => Math.sign((q1[0] - p[0]) * (r[1] - p[1]) - (q1[1] - p[1]) * (r[0] - p[0]));
    // 両方とも元の輪の辺そのままの組（元のデータにある交差。ここでは2つの輪の閉じる辺どうし）は除く
    const key = (x: Pt, y: Pt) => `${x[0]},${x[1]}>${y[0]},${y[1]}`;
    const origSegs = new Set([...segs(q(aOrig)), ...segs(q(bOrig))].map(([x, y]) => key(x, y)));
    let brute = 0;
    for (const [p1, p2] of segs(rings[0])) {
      for (const [p3, p4] of segs(rings[1])) {
        if (!(o(p1, p2, p3) * o(p1, p2, p4) < 0 && o(p3, p4, p1) * o(p3, p4, p2) < 0)) continue;
        if (origSegs.has(key(p1, p2)) && origSegs.has(key(p3, p4))) continue;
        brute++;
      }
    }
    expect(brute).toBeGreaterThan(0);
    expect(found.length).toBe(brute);
    expect(new Set(found.map((p) => `${p.at[0]},${p.at[1]}`)).size).toBe(found.length);
  });

  it("隣り合う緯度の点を取り違えない（元の辺かどうかの判定）", () => {
    // 1/100000 度ずつずれた点。元の辺そのままなので、交差があっても数えない
    const a = [P(0, 0), P(10, 0.01), P(10, 10), P(0, 10)];
    const b = [P(5, -5), P(5, 5), P(4, 5), P(4, -5)];
    expect(findLandProblems([q(a), q(b)], [a, b], Q).filter((p) => p.kind === "crossing")).toEqual([]);
  });

  it("元のデータにもともとある交差は数えない", () => {
    const a = square(0, 0, 10, 10);
    const b = square(5, 5, 15, 15);
    expect(findLandProblems([q(a), q(b)], [a, b], Q)).toEqual([]);
  });

  it("穴が外周の外に出たのを見つける（交差がなくても）", () => {
    const outer = square(0, 0, 10, 10);
    const hole = [...square(3, 3, 6, 6)].reverse();
    // 間引いた外周が穴を飛び越えて小さくなった
    const smaller = square(0, 0, 2, 2);
    const found = findLandProblems([q(smaller), q(hole)], [outer, hole], Q);
    expect(found.map((p) => p.kind)).toContain("nesting");
    // 原因の外周（0）も直す対象になる
    expect(found.filter((p) => p.kind === "nesting").map((p) => p.ring).sort()).toEqual([0, 1]);
  });

  it("向きが変わった・点が足りない輪を見つける", () => {
    const a = square(0, 0, 10, 10);
    expect(findLandProblems([q([...a].reverse())], [a], Q).map((p) => p.kind)).toEqual(["orientation"]);
    expect(findLandProblems([[P(0, 0), P(1, 0), P(0, 0)]], [a], Q).map((p) => p.kind)).toEqual(["degenerate"]);
  });
});
