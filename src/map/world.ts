// 地図データを「世界座標」に直し、描画しやすい形（範囲つきの小分け、拡大度ごとの間引き）にまとめる。
// DOM にも React にも依存しない（テストから読む）。
//
// 世界座標はメルカトル図法。北緯 REF_LAT（首都圏の中ほど）で「Y = −緯度」と値も傾きも一致するようにそろえてある。
//   X = 経度 × KX（KX = cos REF_LAT）
//   Y = −(REF_LAT + KX × (180/π) × (M(緯度) − M(REF_LAT)))、M(φ) = ln tan(π/4 + φ/2)（φ はラジアン）
// 首都圏（北緯 34.8〜36.4 度）では縦の縮尺の違いは ±1% ほど。北に行くほど大きく描かれる。
// 画面のドット = 世界座標 × z（z は世界座標 1 単位あたりのドット数。経度 1 度は KX × z ドット）。
import type { LonLatPath, MapData, Station } from "../../shared/geo/map-data.ts";
import { DENSE_TARGET_PX, MAP_DOT_PX } from "./config.ts";

/** 縮尺をそろえる緯度（度） */
export const REF_LAT = 35.6;
const RAD = Math.PI / 180;
export const KX = Math.cos(REF_LAT * RAD);
/** メルカトルの値（ラジアン）を世界座標の単位に直す係数 */
const KY = KX / RAD;
const mercator = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2));
const M_REF = mercator(REF_LAT);

export const toWorldX = (lon: number) => lon * KX;
export const toWorldY = (lat: number) => -(REF_LAT + KY * (mercator(lat) - M_REF));
export const toLon = (x: number) => x / KX;
export const toLat = (y: number) => (2 * Math.atan(Math.exp((-y - REF_LAT) / KY + M_REF)) - Math.PI / 2) / RAD;

/** 点の列（世界座標 [X0, Y0, X1, Y1, ...]）と、その範囲 */
export type Shape = {
  readonly pts: Float64Array;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
};

/** 間引きの段階。z がこの値以下のときに使う（最後の段階は間引かない）。中身ははじめて読んだときに作る */
export type Lod = {
  /** この段階を使う z の上限 */
  readonly maxZ: number;
  /** 陸地の輪郭（閉じた多角形） */
  readonly land: readonly Shape[];
  /** 線路（小分けにしたもの） */
  readonly rails: readonly Shape[];
  readonly rivers: readonly Shape[];
};

export type MapWorld = {
  readonly lods: readonly Lod[];
  /** 地図データのある範囲（世界座標）。外は「地図の外」として描く */
  readonly bounds: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
  /** 駅の世界座標（stations と同じ順） */
  readonly stationX: Float64Array;
  readonly stationY: Float64Array;
};

function shapeOf(pts: Float64Array): Shape {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    const x = pts[i];
    const y = pts[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { pts, minX, minY, maxX, maxY };
}

function toWorld(path: LonLatPath): Float64Array {
  const out = new Float64Array(path.length);
  for (let i = 0; i < path.length; i += 2) {
    out[i] = toWorldX(path[i]);
    out[i + 1] = toWorldY(path[i + 1]);
  }
  return out;
}

/** ダグラス・ポイカーの方法で間引く（tol は世界座標の距離。点から線分までの距離で測る）。両端は残す */
export function simplify(pts: Float64Array, tol: number): Float64Array {
  const n = pts.length / 2;
  if (n <= 2 || tol <= 0) return pts;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: number[] = [0, n - 1];
  const tol2 = tol * tol;
  while (stack.length > 0) {
    const b = stack.pop()!;
    const a = stack.pop()!;
    const ax = pts[a * 2];
    const ay = pts[a * 2 + 1];
    const dx = pts[b * 2] - ax;
    const dy = pts[b * 2 + 1] - ay;
    const len2 = dx * dx + dy * dy;
    let best = -1;
    let bestD = tol2;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i * 2] - ax;
      const py = pts[i * 2 + 1] - ay;
      let d2: number;
      if (len2 === 0) d2 = px * px + py * py;
      else {
        // 線分の外に出る点（折り返し）は、近いほうの端までの距離で測る
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
        const ex = px - dx * t;
        const ey = py - dy * t;
        d2 = ex * ex + ey * ey;
      }
      if (d2 > bestD) {
        bestD = d2;
        best = i;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push(a, best, best, b);
    }
  }
  let m = 0;
  for (let i = 0; i < n; i++) if (keep[i]) m++;
  const out = new Float64Array(m * 2);
  let k = 0;
  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue;
    out[k++] = pts[i * 2];
    out[k++] = pts[i * 2 + 1];
  }
  return out;
}

/** 線を最大 size 点ずつに小分けにする（隣どうしは端の点を共有する） */
function chunk(pts: Float64Array, size: number): Float64Array[] {
  const n = pts.length / 2;
  if (n <= size) return [pts];
  const out: Float64Array[] = [];
  for (let s = 0; s < n - 1; s += size - 1) {
    const e = Math.min(n, s + size);
    out.push(pts.slice(s * 2, e * 2));
  }
  return out;
}

/**
 * 閉じた多角形を、座標軸に平行な直線 v（axis 0 は X、1 は Y）の片側（less なら v 以下の側）だけに切り取る
 * （サザーランド・ホッジマンの方法で1辺だけ）。切り口は直線の上の辺になる。
 */
function clipHalf(pts: Float64Array, axis: 0 | 1, v: number, less: boolean): Float64Array {
  const n = pts.length / 2;
  const out: number[] = [];
  const inside = (i: number) => (less ? pts[i * 2 + axis] <= v : pts[i * 2 + axis] >= v);
  for (let i = 0; i < n; i++) {
    const j = (i + n - 1) % n;
    const iin = inside(i);
    if (iin !== inside(j)) {
      const ax = pts[j * 2];
      const ay = pts[j * 2 + 1];
      const bx = pts[i * 2];
      const by = pts[i * 2 + 1];
      const a = axis === 0 ? ax : ay;
      const b = axis === 0 ? bx : by;
      const t = (v - a) / (b - a);
      if (axis === 0) out.push(v, ay + (by - ay) * t);
      else out.push(ax + (bx - ax) * t, v);
    }
    if (iin) out.push(pts[i * 2], pts[i * 2 + 1]);
  }
  return Float64Array.from(out);
}

/** 陸地の断片の点の数の目安。これより多い輪は範囲を二分して切り分ける */
const LAND_CHUNK = 512;
/** 切り分けの上限（深さ、断片の範囲の長い辺） */
const LAND_SPLIT_DEPTH = 10;
const LAND_SPLIT_MIN_SIZE = 1e-3;

/**
 * 大きな陸地の輪を、範囲の長い辺の真ん中で二分することをくり返して、小さな断片に分ける。
 * 見えている断片だけを描けるようにするため（本州の一部が見えるだけで全体を計算しないように）。
 * 切り口の辺は両側の断片で向きが逆になるので、全部の断片を1回の塗り（nonzero）にまとめれば、分ける前と同じ絵になる。
 * 断片ごとに別々に塗ると穴が埋まるので、そうしないこと。
 */
export function splitLand(pts: Float64Array, out: Float64Array[] = [], depth = 0): Float64Array[] {
  const n = pts.length / 2;
  const s = shapeOf(pts);
  const w = s.maxX - s.minX;
  const h = s.maxY - s.minY;
  if (n <= LAND_CHUNK || depth >= LAND_SPLIT_DEPTH || Math.max(w, h) < LAND_SPLIT_MIN_SIZE) {
    out.push(pts);
    return out;
  }
  const axis = w >= h ? 0 : 1;
  const mid = axis === 0 ? (s.minX + s.maxX) / 2 : (s.minY + s.maxY) / 2;
  const a = clipHalf(pts, axis, mid, true);
  const b = clipHalf(pts, axis, mid, false);
  // 切っても点が減らない（切り口の点ばかり増える）ときは、そのまま残す
  if (a.length + b.length > pts.length * 1.5) {
    out.push(pts);
    return out;
  }
  if (a.length >= 6) splitLand(a, out, depth + 1);
  if (b.length >= 6) splitLand(b, out, depth + 1);
  return out;
}

/**
 * 地図の上でこれより近い駅どうしは、表示の位置だけ押し広げる（世界座標の距離）。
 * 元のデータで重なっている駅（例: 人吉と人吉温泉）も、拡大すれば押し分けられるようにするため。
 * 首都圏で一番近い組（上野広小路と上野御徒町、約 1.94e-4）より少し小さくして、首都圏の駅は動かさない。
 * 路線の距離などの計算は元の経度・緯度のままで、ここで動かすのは地図に描く位置だけ。
 */
export const MIN_STATION_SEP = 1.9e-4;
const SEP_ITERATIONS = 8;

/** 近すぎる駅を押し広げる（ID の順で決まった順に処理する）。動かした駅の数を返す */
function separateStations(xs: Float64Array, ys: Float64Array, ids: readonly string[]): number {
  const moved = new Set<number>();
  for (let iter = 0; iter < SEP_ITERATIONS; iter++) {
    const order = Array.from(xs.keys()).sort((a, b) => xs[a] - xs[b] || (ids[a] < ids[b] ? -1 : 1));
    const pairs: [number, number][] = [];
    for (let p = 0; p < order.length; p++) {
      for (let q = p + 1; q < order.length; q++) {
        const i = order[p];
        const j = order[q];
        if (xs[j] - xs[i] >= MIN_STATION_SEP) break;
        if (Math.hypot(xs[j] - xs[i], ys[j] - ys[i]) < MIN_STATION_SEP) pairs.push(ids[i] < ids[j] ? [i, j] : [j, i]);
      }
    }
    if (pairs.length === 0) break;
    pairs.sort((a, b) => (ids[a[0]] < ids[b[0]] ? -1 : ids[a[0]] > ids[b[0]] ? 1 : ids[a[1]] < ids[b[1]] ? -1 : 1));
    for (const [i, j] of pairs) {
      let dx = xs[j] - xs[i];
      let dy = ys[j] - ys[i];
      let d = Math.hypot(dx, dy);
      if (d >= MIN_STATION_SEP) continue;
      if (d === 0) {
        // 完全に重なっているときは東西に分ける（ID の小さいほうを西に）
        dx = 1;
        dy = 0;
        d = 1;
      }
      // 少しだけ余分に離して、浮動小数の誤差でしきい値を割らないようにする
      const push = (MIN_STATION_SEP * 1.001 - Math.hypot(xs[j] - xs[i], ys[j] - ys[i])) / 2;
      xs[i] -= (dx / d) * push;
      ys[i] -= (dy / d) * push;
      xs[j] += (dx / d) * push;
      ys[j] += (dy / d) * push;
      moved.add(i);
      moved.add(j);
    }
  }
  return moved.size;
}

/** 世界座標で一番近い2駅の間隔（同じ点は 0） */
export function minStationSep(xs: Float64Array, ys: Float64Array): number {
  const order = Array.from(xs.keys()).sort((a, b) => xs[a] - xs[b]);
  let min = Infinity;
  for (let p = 0; p < order.length; p++) {
    for (let q = p + 1; q < order.length; q++) {
      const dx = xs[order[q]] - xs[order[p]];
      if (dx >= min) break;
      const d = Math.hypot(dx, ys[order[q]] - ys[order[p]]);
      if (d < min) min = d;
    }
  }
  return min;
}

/** 間引きの段階の z（世界座標 1 単位あたりのドット数）。間引きの許容誤差はその z で 0.5 ドット */
const LOD_ZS = [12, 30, 70, 150, 400, 1100, 3000, 8000];
const CHUNK = 48;

export type BuildWorldOptions = {
  /** 大きな陸地を断片に分ける（既定 true。false は確かめ用） */
  splitLand?: boolean;
};

export function buildWorld(map: MapData, stations: readonly Station[], opts: BuildWorldOptions = {}): MapWorld {
  const land = map.land.map(toWorld);
  const rails = map.rails.map(toWorld);
  const rivers = map.rivers.map(toWorld);
  const lods: Lod[] = [];
  const pieces = (r: Float64Array) => (opts.splitLand === false ? [r] : splitLand(r));
  // 段階ごとの間引きは、はじめて使うときに作る（全国の陸地は大きく、起動時に全部作ると画面が止まるため）
  const make = (tol: number, maxZ: number): Lod => {
    let land1: Shape[] | null = null;
    let rails1: Shape[] | null = null;
    let rivers1: Shape[] | null = null;
    return {
      maxZ,
      get land() {
        return (land1 ??= land
          .map((r) => simplify(r, tol))
          .filter((r) => r.length >= 6)
          .flatMap(pieces)
          .map(shapeOf));
      },
      get rails() {
        return (rails1 ??= rails.flatMap((p) => chunk(simplify(p, tol), CHUNK).map(shapeOf)));
      },
      get rivers() {
        return (rivers1 ??= rivers.flatMap((p) => chunk(simplify(p, tol), CHUNK).map(shapeOf)));
      },
    };
  };
  for (const z of LOD_ZS) lods.push(make(0.5 / z, z));
  lods.push(make(0, Infinity));
  const stationX = new Float64Array(stations.length);
  const stationY = new Float64Array(stations.length);
  stations.forEach((s, i) => {
    stationX[i] = toWorldX(s.lon);
    stationY[i] = toWorldY(s.lat);
  });
  separateStations(
    stationX,
    stationY,
    stations.map((s) => s.id),
  );
  const sep = minStationSep(stationX, stationY);
  if (sep < MIN_STATION_SEP * 0.9) console.warn(`駅の表示の位置を離しきれませんでした（最小の間隔 ${sep}）`);
  const b = map.bbox;
  const bounds = { minX: toWorldX(b[0]), maxX: toWorldX(b[2]), minY: toWorldY(b[3]), maxY: toWorldY(b[1]) };
  return { lods, bounds, stationX, stationY };
}

/** 全部の駅が入る範囲（世界座標） */
export function stationBounds(world: MapWorld): { minX: number; minY: number; maxX: number; maxY: number } {
  const xs = world.stationX;
  const ys = world.stationY;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < xs.length; i++) {
    minX = Math.min(minX, xs[i]);
    maxX = Math.max(maxX, xs[i]);
    minY = Math.min(minY, ys[i]);
    maxY = Math.max(maxY, ys[i]);
  }
  return { minX, minY, maxX, maxY };
}

/** 一番近い駅どうしでも区別して押せるまで拡大できる拡大度（駅の表示の位置は離してあるので間隔は 0 にならない） */
export function maxZoomFor(world: MapWorld): number {
  const sep = Math.max(minStationSep(world.stationX, world.stationY), MIN_STATION_SEP * 0.9);
  return DENSE_TARGET_PX / MAP_DOT_PX / sep;
}

export function lodFor(world: MapWorld, z: number): Lod {
  for (const l of world.lods) if (z <= l.maxZ) return l;
  return world.lods[world.lods.length - 1];
}
