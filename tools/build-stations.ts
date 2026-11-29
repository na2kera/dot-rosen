// 駅データと地図データを元データから作り直す（全国）。
//   pnpm data:build
//
// 入力（data-src/ 以下。コミットしない。取得手順は tools/README.md）
//   data-src/n02/N02-25_GML.zip                 国土数値情報 鉄道データ 2025年版（CC BY 4.0）
//   data-src/n03/N03-20250101_<県番号>_GML.zip  国土数値情報 行政区域データ 2025年版（CC BY 4.0）。01〜47 の全部
//   data-src/ne/ne_10m_rivers_lake_centerlines.geojson  Natural Earth（パブリックドメイン。確認用に読むだけ）
//
// 出力
//   public/data/stations.json   駅と路線の表
//   public/data/map.json        陸地・線路・川
//   tools/out/stations-report.txt, tools/out/map-debug.png   確認用（コミットしない）
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { readZipEntry } from "./lib/zip.ts";
import { ROOT } from "./lib/paths.ts";
import {
  bboxOf,
  distM,
  insidePolygon,
  lineMidpoint,
  M_PER_DEG_LAT,
  mPerDegLon,
  pointSegDistM,
  ringAreaM2,
  simplifyLine,
  windingNumber,
  type BBoxT,
  type Pt,
} from "./lib/geo.ts";
import { cancelEdges, edgesToRings, findLandProblems, LandCheckCache, polygonEdges, quantizeRing, simplifyRingTol, type Edge } from "./lib/land.ts";
import {
  encodePath,
  PREF_CODES,
  PREF_NAMES,
  type BBox,
  type LineInfo,
  type MapFile,
  type PrefCode,
  type Station,
  type StationsFile,
} from "../shared/geo/map-data.ts";
import { createIndexed, fillRect, drawLine, fillPolygons, setPixel, type Palette } from "../shared/pix/index.ts";
import { writePng } from "./lib/raster.ts";

const SRC = path.join(ROOT, "data-src");
const OUT_PUBLIC = path.join(ROOT, "public/data");
const OUT_DEBUG = path.join(ROOT, "tools/out");

/** 座標の量子化（1/q 度単位。1e5 で約 1m） */
const Q = 100_000;
/** 地図の範囲（陸地・駅・線路の範囲）に足す余白（度）。外側へ 0.01 度単位に丸める */
const BBOX_PAD = 0.05;
/** 陸地を細かく描く範囲（前の地図の範囲。首都圏とその周辺）。ここと駅の近くは細かく間引く */
const FINE_BBOX: BBoxT = [138.6, 34.8, 141.0, 36.4];
/** 駅からこの距離（メートル）以内の陸地も細かく間引く */
const FINE_NEAR_STATION_M = 1_500;
/** 同じ駅名をまとめる距離（メートル。連鎖してよい） */
const MERGE_DIST_M = 600;
/** 線路の間引きの許容誤差（メートル） */
const RAIL_TOL_M = 40;
/** 陸地の間引きの許容誤差（メートル）と、これより小さい陸地（平方メートル。間引く前の面積）は捨てる */
const LAND_FINE = { tolM: 15, minAreaM2: 3_000 };
const LAND_COARSE = { tolM: 40, minAreaM2: 100_000 };
/** 間引いた陸地が壊れていたら、許容誤差を半分にしてやり直す回数と、やり直す範囲（下の simplifyLand の説明） */
const LAND_RETRIES = 4;
const LAND_RETRY_RADIUS_M = 2_000;
const LAND_LOCAL_RETRY_POINTS = 5_000;
/** どの市区町村にも入らない駅を、最寄りの市区町村に寄せる最大距離（メートル） */
const PREF_SNAP_M = 3_000;

type Feature<G> = { properties: Record<string, string | null>; geometry: G };
type LineGeom = { type: "LineString"; coordinates: Pt[] } | { type: "MultiLineString"; coordinates: Pt[][] };
type PolyGeom = { type: "Polygon"; coordinates: Pt[][] } | { type: "MultiPolygon"; coordinates: Pt[][][] };

const report: string[] = [];
const log = (s = "") => {
  report.push(s);
  console.log(s);
};
const t0 = performance.now();
const lap = (label: string) => console.log(`  …${label}（${((performance.now() - t0) / 1000).toFixed(1)} 秒、ヒープ ${(process.memoryUsage().heapUsed / 2 ** 30).toFixed(2)} GiB）`);

function readGeoJson<G>(zip: string, entry: string): Feature<G>[] {
  const text = readZipEntry(zip, entry).toString("utf8");
  return (JSON.parse(text) as { features: Feature<G>[] }).features;
}

const round5 = (v: number) => Math.round(v * 1e5) / 1e5;
const prefKey = (code: number) => String(code).padStart(2, "0");

/** 点を格子で引く索引（近くの点を探すため） */
class PointGrid {
  private readonly cells = new Map<string, Pt[]>();
  constructor(private readonly cell: number) {}
  private key(cx: number, cy: number) {
    return `${cx},${cy}`;
  }
  add(p: Pt): void {
    const k = this.key(Math.floor(p[0] / this.cell), Math.floor(p[1] / this.cell));
    let a = this.cells.get(k);
    if (!a) this.cells.set(k, (a = []));
    a.push(p);
  }
  /** p から distM メートル以内に点があるか（平面近似） */
  near(p: Pt, dist: number): boolean {
    const kx = mPerDegLon(p[1]);
    const rx = Math.ceil(dist / kx / this.cell);
    const ry = Math.ceil(dist / M_PER_DEG_LAT / this.cell);
    const cx = Math.floor(p[0] / this.cell);
    const cy = Math.floor(p[1] / this.cell);
    const d2 = dist * dist;
    for (let x = cx - rx; x <= cx + rx; x++) {
      for (let y = cy - ry; y <= cy + ry; y++) {
        for (const q of this.cells.get(this.key(x, y)) ?? []) {
          const dx = (q[0] - p[0]) * kx;
          const dy = (q[1] - p[1]) * M_PER_DEG_LAT;
          if (dx * dx + dy * dy <= d2) return true;
        }
      }
    }
    return false;
  }
}

// ---------------------------------------------------------------- 行政区域（N03）
type Muni = { pref: PrefCode; name: string; rings: Pt[][]; bbox: BBoxT };

function loadMunicipalities(code: PrefCode): Muni[] {
  const k = prefKey(code);
  const zip = path.join(SRC, `n03/N03-20250101_${k}_GML.zip`);
  const feats = readGeoJson<PolyGeom>(zip, `N03-20250101_${k}.geojson`);
  const out: Muni[] = [];
  for (const f of feats) {
    const g = f.geometry;
    if (!g) continue;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
    const p = f.properties;
    const name = [p.N03_001, p.N03_003, p.N03_004].filter(Boolean).join("");
    for (const rings of polys) out.push({ pref: code, name, rings, bbox: bboxOf(rings[0]) });
  }
  return out;
}

/** 市区町村の範囲を格子で引く索引（都道府県の判定のため） */
class MuniIndex {
  private readonly cells = new Map<string, number[]>();
  private static readonly CELL = 0.1;
  constructor(readonly munis: readonly Muni[]) {
    munis.forEach((m, i) => {
      const c = MuniIndex.CELL;
      for (let x = Math.floor(m.bbox[0] / c); x <= Math.floor(m.bbox[2] / c); x++) {
        for (let y = Math.floor(m.bbox[1] / c); y <= Math.floor(m.bbox[3] / c); y++) {
          const k = `${x},${y}`;
          let a = this.cells.get(k);
          if (!a) this.cells.set(k, (a = []));
          a.push(i);
        }
      }
    });
  }
  /** 範囲 [lon0, lat0]〜[lon1, lat1] にかかる市区町村（重複なし） */
  candidates(lon0: number, lat0: number, lon1: number, lat1: number): Muni[] {
    const c = MuniIndex.CELL;
    const seen = new Set<number>();
    for (let x = Math.floor(lon0 / c); x <= Math.floor(lon1 / c); x++) {
      for (let y = Math.floor(lat0 / c); y <= Math.floor(lat1 / c); y++) for (const i of this.cells.get(`${x},${y}`) ?? []) seen.add(i);
    }
    return [...seen].sort((a, b) => a - b).map((i) => this.munis[i]);
  }
}

function prefOf(index: MuniIndex, p: Pt): { pref: PrefCode | null; muni: string | null; snappedM: number } {
  for (const m of index.candidates(p[0], p[1], p[0], p[1])) {
    if (p[0] < m.bbox[0] || p[0] > m.bbox[2] || p[1] < m.bbox[1] || p[1] > m.bbox[3]) continue;
    if (insidePolygon(m.rings, p)) return { pref: m.pref, muni: m.name, snappedM: 0 };
  }
  // どこにも入らない（埋立地の端や水上など）: 最寄りの市区町村に寄せる。探す範囲は緯度・経度で別々に求める
  const padLon = PREF_SNAP_M / mPerDegLon(p[1]);
  const padLat = PREF_SNAP_M / M_PER_DEG_LAT;
  let best: Muni | null = null;
  let bestD = Infinity;
  for (const m of index.candidates(p[0] - padLon, p[1] - padLat, p[0] + padLon, p[1] + padLat)) {
    if (p[0] < m.bbox[0] - padLon || p[0] > m.bbox[2] + padLon || p[1] < m.bbox[1] - padLat || p[1] > m.bbox[3] + padLat) continue;
    for (const r of m.rings) {
      for (let i = 1; i < r.length; i++) {
        const d = pointSegDistM(p, r[i - 1], r[i]);
        if (d < bestD) {
          bestD = d;
          best = m;
        }
      }
    }
  }
  if (best && bestD <= PREF_SNAP_M) return { pref: best.pref, muni: best.name, snappedM: bestD };
  return { pref: null, muni: null, snappedM: bestD };
}

/**
 * 全国の市区町村ポリゴンを1つの陸地（外周の輪）にまとめる。
 * 全部の辺を一度に表に入れると大きすぎるので、県ごとに県内の境界を消してから、県どうしの境界を消す。
 * 間引きや面積での除外より前に、元の頂点のまま消す。
 */
function buildLand(munis: readonly Muni[]): { rings: Pt[][]; stats: string[] } {
  const all: Edge[] = [];
  const perPref: string[] = [];
  for (const code of PREF_CODES) {
    const own = munis.filter((m) => m.pref === code);
    const edges: Edge[] = [];
    for (const m of own) for (const e of polygonEdges(m.rings)) edges.push(e);
    const left = cancelEdges(edges);
    for (const e of left) all.push(e);
    perPref.push(`${code}:${edges.length}→${left.length}`);
  }
  const outline = cancelEdges(all);
  const { rings, open } = edgesToRings(outline);
  if (open > 0) throw new Error(`陸地の外周に閉じない輪が ${open} 個あります`);
  return {
    rings,
    stats: [
      `陸地: 市区町村ポリゴン ${munis.length} 個`,
      `  県内の境界を消した後の辺（県:元→残り） ${perPref.join(" ")}`,
      `  県どうしの境界を消した後の外周の辺 ${outline.length} 本、輪 ${rings.length} 個`,
    ],
  };
}

/**
 * 陸地を場所によって細かさを変えて間引き、量子化し、壊れていないか確かめる（壊れた輪は許容誤差を下げてやり直す）。
 * - 小さい陸地を捨てるかどうかは、間引く前の面積で決める（間引きで面積が少し変わっても、結果が揺れないように）
 * - 間引きで点が足りなくなった・面積が半分未満になった輪（degenerate）、向きが変わった輪（orientation）、
 *   入れ子が変わった輪（nesting。原因の輪も含む）は、許容誤差を半分にしてやり直す。点が LAND_LOCAL_RETRY_POINTS より多い
 *   大きな輪は、問題の場所から LAND_RETRY_RADIUS_M 以内の頂点だけ、それ以外は輪全体。LAND_RETRIES 回で直らなければ失敗させる
 * - 間引き（ダグラス・ポイカー）でできる線分の交差は、やり直しの対象にしない。直そうとすると点が 2.5 倍に増えても
 *   収束しなかった。交差でずれるのは許容誤差（15m か 40m）の幅の細い部分だけで、首都圏だけだったころの地図データにもあった。
 *   数と場所はレポートに出す
 */
function simplifyLand(raw: Pt[][], fineAt: (p: Pt) => boolean): { rings: Pt[][]; stats: string[]; crossings: string[] } {
  type Item = { ring: Pt[]; tol: Float64Array; area: number; out: Pt[] | null; dirty: boolean };
  const items: Item[] = [];
  let droppedEarly = 0;
  for (const ring of raw) {
    const fine = ring.map(fineAt);
    const anyFine = fine.some(Boolean);
    const area = Math.abs(ringAreaM2(ring));
    if (area < (anyFine ? LAND_FINE.minAreaM2 : LAND_COARSE.minAreaM2)) {
      droppedEarly++;
      continue;
    }
    const tol = Float64Array.from(fine, (f) => (f ? LAND_FINE.tolM : LAND_COARSE.tolM));
    items.push({ ring, tol, area, out: null, dirty: true });
  }
  const stats: string[] = [`陸地: 間引く前に小さいので捨てた輪 ${droppedEarly} 個、残り ${items.length} 個`];
  const cache = new LandCheckCache();
  const halve = (it: Item, at: Pt) => {
    it.dirty = true;
    if (it.ring.length <= LAND_LOCAL_RETRY_POINTS) {
      for (let i = 0; i < it.tol.length; i++) it.tol[i] /= 2;
      return;
    }
    const kx = mPerDegLon(at[1]);
    it.ring.forEach((v, i) => {
      const dx = (v[0] - at[0]) * kx;
      const dy = (v[1] - at[1]) * M_PER_DEG_LAT;
      if (dx * dx + dy * dy <= LAND_RETRY_RADIUS_M ** 2) it.tol[i] /= 2;
    });
  };
  for (let attempt = 0; ; attempt++) {
    // 許容誤差が変わった輪だけ間引き直す
    const collapsed: number[] = [];
    items.forEach((it, k) => {
      if (!it.dirty) return;
      it.dirty = false;
      const s = simplifyRingTol(it.ring, it.tol);
      const qr = s ? quantizeRing(s, Q) : null;
      it.out = qr && qr.length >= 3 && Math.abs(ringAreaM2(qr)) >= it.area / 2 ? qr : null;
      if (!it.out) collapsed.push(k);
    });
    const kept: number[] = [];
    const rings: Pt[][] = [];
    items.forEach((it, k) => {
      if (!it.out) return;
      kept.push(k);
      rings.push(it.out);
    });
    const problems = findLandProblems(
      rings,
      kept.map((k) => items[k].ring),
      Q,
      { ids: kept, cache },
    );
    // 間引きで消えた輪も「点が足りない」として扱う
    const fatal: { item: number; kind: string; at: Pt }[] = [
      ...items.flatMap((it, k) => (it.out ? [] : [{ item: k, kind: "degenerate", at: it.ring[0] }])),
      ...problems.filter((p) => p.kind !== "crossing").map((p) => ({ item: kept[p.ring], kind: p.kind, at: p.at })),
    ];
    const crossings = problems.filter((p) => p.kind === "crossing");
    const kinds = new Map<string, number>();
    for (const p of fatal) kinds.set(p.kind, (kinds.get(p.kind) ?? 0) + 1);
    log(
      `陸地（${attempt + 1} 回目）: 輪 ${rings.length} 個、${rings.reduce((n, r) => n + r.length, 0)} 点、` +
        `壊れた輪 ${new Set(fatal.map((p) => p.item)).size} 個` +
        (fatal.length ? `（${[...kinds].map(([k, v]) => `${k}=${v}`).join(", ")}）` : "") +
        `、線分の交差 ${crossings.length} か所`,
    );
    for (const p of fatal.slice(0, 20)) log(`  ${p.kind} 輪${p.item}（${items[p.item].ring.length} 点） (${p.at[1].toFixed(5)}, ${p.at[0].toFixed(5)})`);
    lap(`陸地の検査 ${attempt + 1} 回目`);
    if (fatal.length === 0) {
      stats.push(
        `陸地: 輪 ${rings.length} 個、${rings.reduce((n, r) => n + r.length, 0)} 点（やり直し ${attempt} 回）。` +
          `間引きでできた線分の交差 ${crossings.length} か所（やり直さない。場所はレポートの最後）`,
      );
      const where = crossings.map(
        (p) => `  (${p.at[1].toFixed(5)}, ${p.at[0].toFixed(5)}) 輪${kept[p.ring]}${p.with === p.ring ? " の中" : ` と 輪${kept[p.with!]}`}`,
      );
      return { rings, stats, crossings: where };
    }
    if (attempt >= LAND_RETRIES) throw new Error(`陸地の間引きで壊れた輪が残りました（${new Set(fatal.map((p) => p.item)).size} 個）`);
    for (const p of fatal) halve(items[p.item], p.at);
  }
}

// ---------------------------------------------------------------- 駅（N02）
type RawStation = {
  name: string;
  line: string;
  operator: string;
  kind: string;
  code: string;
  group: string;
  pt: Pt;
};

function loadStations(): RawStation[] {
  const feats = readGeoJson<LineGeom>(path.join(SRC, "n02/N02-25_GML.zip"), "N02-25_GML/UTF-8/N02-25_Station.geojson");
  return feats.map((f) => {
    const g = f.geometry;
    const coords = g.type === "LineString" ? g.coordinates : g.coordinates.flat();
    const p = f.properties;
    return {
      name: p.N02_005!,
      line: p.N02_003!,
      operator: p.N02_004!,
      kind: p.N02_001!,
      code: p.N02_005c!,
      group: p.N02_005g!,
      pt: lineMidpoint(coords),
    };
  });
}

class UnionFind {
  parent: number[];
  constructor(n: number) {
    this.parent = Array.from({ length: n }, (_, i) => i);
  }
  find(i: number): number {
    while (this.parent[i] !== i) {
      this.parent[i] = this.parent[this.parent[i]];
      i = this.parent[i];
    }
    return i;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
}

// ---------------------------------------------------------------- 線路（N02）
function loadRails(): Pt[][] {
  const feats = readGeoJson<LineGeom>(path.join(SRC, "n02/N02-25_GML.zip"), "N02-25_GML/UTF-8/N02-25_RailroadSection.geojson");
  const lines: Pt[][] = [];
  for (const f of feats) {
    const g = f.geometry;
    for (const c of g.type === "LineString" ? [g.coordinates] : g.coordinates) lines.push(c);
  }
  return lines;
}

/** 端点を共有する線をつないで長い線にする（分岐のない点だけでつなぐ） */
function chainLines(lines: Pt[][]): Pt[][] {
  const key = (p: Pt) => `${p[0]},${p[1]}`;
  // 重複する線を除く
  const seen = new Set<string>();
  const uniq: Pt[][] = [];
  for (const l of lines) {
    const k1 = l.map(key).join(";");
    const k2 = [...l].reverse().map(key).join(";");
    if (seen.has(k1) || seen.has(k2)) continue;
    seen.add(k1);
    uniq.push(l);
  }
  const ends = new Map<string, number[]>();
  uniq.forEach((l, i) => {
    for (const p of [l[0], l[l.length - 1]]) {
      const k = key(p);
      let a = ends.get(k);
      if (!a) ends.set(k, (a = []));
      a.push(i);
    }
  });
  const used = new Uint8Array(uniq.length);
  const out: Pt[][] = [];
  const extend = (chain: Pt[]) => {
    for (;;) {
      const k = key(chain[chain.length - 1]);
      const a = ends.get(k)!;
      if (a.length !== 2) return;
      const nextI = a.find((i) => !used[i]);
      if (nextI === undefined) return;
      used[nextI] = 1;
      const l = uniq[nextI];
      const seg = key(l[0]) === k ? l : [...l].reverse();
      chain.push(...seg.slice(1));
    }
  };
  for (let i = 0; i < uniq.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const chain = [...uniq[i]];
    extend(chain);
    chain.reverse();
    extend(chain);
    out.push(chain);
  }
  return out;
}

// ---------------------------------------------------------------- 川（Natural Earth）
/** 日本のあたり（川の確認用） */
const JAPAN_ROUGH: BBoxT = [122, 20, 154, 46];

function loadRivers(): { lines: Pt[][]; names: string[] } {
  const file = path.join(SRC, "ne/ne_10m_rivers_lake_centerlines.geojson");
  const feats = (JSON.parse(fs.readFileSync(file, "utf8")) as { features: Feature<LineGeom>[] }).features;
  const inJapan = (p: Pt) => p[0] >= JAPAN_ROUGH[0] && p[0] <= JAPAN_ROUGH[2] && p[1] >= JAPAN_ROUGH[1] && p[1] <= JAPAN_ROUGH[3];
  const lines: Pt[][] = [];
  const names: string[] = [];
  for (const f of feats) {
    if (!f.geometry) continue;
    const parts = f.geometry.type === "LineString" ? [f.geometry.coordinates] : f.geometry.coordinates;
    let hit = false;
    for (const c of parts) {
      if (c.some(inJapan)) {
        lines.push(c);
        hit = true;
      }
    }
    if (hit) names.push(String(f.properties.name ?? "?"));
  }
  return { lines, names };
}

// ---------------------------------------------------------------- 本体
function main(): void {
  fs.mkdirSync(OUT_PUBLIC, { recursive: true });
  fs.mkdirSync(OUT_DEBUG, { recursive: true });
  log(`駅データの生成 ${new Date().toISOString()}`);
  log("元データ: N02-25（鉄道 2025年版）、N03-20250101（行政区域 2025年版、47 都道府県）、Natural Earth 10m");
  log("");

  // 駅（元データ）。陸地を細かく描く範囲を決めるのにも使う
  const raw = loadStations();
  const stationGrid = new PointGrid(0.03);
  for (const s of raw) stationGrid.add(s.pt);

  // 陸地
  const munis = PREF_CODES.flatMap(loadMunicipalities);
  lap("行政区域の読み込み");
  const landRaw = buildLand(munis);
  landRaw.stats.forEach((s) => log(s));
  lap("陸地の外周");
  const inFineBox = (p: Pt) => p[0] >= FINE_BBOX[0] && p[0] <= FINE_BBOX[2] && p[1] >= FINE_BBOX[1] && p[1] <= FINE_BBOX[3];
  const land = simplifyLand(landRaw.rings, (p) => inFineBox(p) || stationGrid.near(p, FINE_NEAR_STATION_M));
  landRaw.rings.length = 0;
  land.stats.forEach((s) => log(s));
  log(
    `  （${LAND_FINE.tolM}m・${LAND_FINE.minAreaM2}㎡: 経度 ${FINE_BBOX[0]}〜${FINE_BBOX[2]}・緯度 ${FINE_BBOX[1]}〜${FINE_BBOX[3]} と駅から ${FINE_NEAR_STATION_M}m 以内。` +
      `それ以外は ${LAND_COARSE.tolM}m・${LAND_COARSE.minAreaM2}㎡）`,
  );

  // 駅
  log("");
  log(`駅（元データ）: ${raw.length} 件（路線ごとの駅）`);
  const uf = new UnionFind(raw.length);
  const byGroup = new Map<string, number>();
  raw.forEach((s, i) => {
    const g = byGroup.get(s.group);
    if (g === undefined) byGroup.set(s.group, i);
    else uf.union(g, i);
  });
  log(`グループコードの種類: ${byGroup.size}`);
  // グループコードでまとめたものに、名前が違うものが入っていないか
  const groupNames = new Map<number, Set<string>>();
  raw.forEach((s, i) => {
    const r = uf.find(i);
    let set = groupNames.get(r);
    if (!set) groupNames.set(r, (set = new Set()));
    set.add(s.name);
  });
  const mixedGroups = [...groupNames.values()].filter((s) => s.size > 1);
  const byName = new Map<string, number[]>();
  raw.forEach((s, i) => {
    let a = byName.get(s.name);
    if (!a) byName.set(s.name, (a = []));
    a.push(i);
  });
  for (const idx of byName.values()) {
    for (let a = 0; a < idx.length; a++) {
      for (let b = a + 1; b < idx.length; b++) {
        if (distM(raw[idx[a]].pt, raw[idx[b]].pt) <= MERGE_DIST_M) uf.union(idx[a], idx[b]);
      }
    }
  }
  const clusters = new Map<number, number[]>();
  raw.forEach((_, i) => {
    const r = uf.find(i);
    let a = clusters.get(r);
    if (!a) clusters.set(r, (a = []));
    a.push(i);
  });
  log(`統合後: ${clusters.size} 駅`);

  // 都道府県の判定と出力用の形
  const muniIndex = new MuniIndex(munis);
  const lineKey = (s: RawStation) => `${s.operator}\t${s.line}`;
  type Built = Omit<Station, "lines"> & { lineKeys: string[]; members: RawStation[]; snappedM: number; muni: string };
  const built: Built[] = [];
  const snapped: string[] = [];
  const unassigned: string[] = [];
  for (const idx of clusters.values()) {
    const members = idx.map((i) => raw[i]);
    const lon = members.reduce((n, s) => n + s.pt[0], 0) / members.length;
    const lat = members.reduce((n, s) => n + s.pt[1], 0) / members.length;
    const res = prefOf(muniIndex, [lon, lat]);
    const names = [...new Set(members.map((m) => m.name))];
    if (names.length > 1) throw new Error(`名前の違う駅がまとまりました: ${names.join(",")}`);
    if (res.pref === null) {
      unassigned.push(`${names[0]} (${round5(lat)}, ${round5(lon)}) 最寄りの市区町村まで ${Math.round(res.snappedM)}m`);
      continue;
    }
    const minGroup = members.map((m) => m.group).sort()[0];
    if (res.snappedM > 0) snapped.push(`${names[0]}（${res.muni}、${Math.round(res.snappedM)}m 寄せた）`);
    built.push({
      id: `s${minGroup}`,
      name: names[0],
      lat: round5(lat),
      lon: round5(lon),
      pref: res.pref,
      lineKeys: [...new Set(members.map(lineKey))],
      members,
      snappedM: res.snappedM,
      muni: res.muni ?? "",
    });
  }
  if (unassigned.length > 0) throw new Error(`都道府県を決められない駅があります:\n${unassigned.join("\n")}`);
  lap("駅の統合と都道府県の判定");
  // 路線の表（運営会社・路線名の順）
  const allLineKeys = [...new Set(built.flatMap((b) => b.lineKeys))].sort((a, b) => a.localeCompare(b, "ja"));
  const lineIndex = new Map(allLineKeys.map((k, i) => [k, i]));
  const lines: LineInfo[] = allLineKeys.map((k) => {
    const [operator, name] = k.split("\t");
    return { name, operator };
  });
  // 駅は ID 順（作り直しても差分が小さくなるように）
  built.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const ids = new Set<string>();
  for (const b of built) {
    if (ids.has(b.id)) throw new Error(`駅 ID が重複しました: ${b.id}`);
    ids.add(b.id);
  }
  const stations: Station[] = built.map((b) => ({
    id: b.id,
    name: b.name,
    lat: b.lat,
    lon: b.lon,
    lines: b.lineKeys.map((k) => lineIndex.get(k)!).sort((x, y) => x - y),
    pref: b.pref,
  }));
  const stationsFile: StationsFile = { v: 1, lines, stations };
  fs.writeFileSync(path.join(OUT_PUBLIC, "stations.json"), JSON.stringify(stationsFile));

  // 集計
  log("");
  log("== 駅数 ==");
  log(`統合前（路線ごとの駅）: ${built.reduce((n, b) => n + b.members.length, 0)} 件`);
  log(`統合後: ${stations.length} 駅`);
  log(`都道府県別: ${PREF_CODES.map((pc) => `${PREF_NAMES[pc]} ${stations.filter((s) => s.pref === pc).length}`).join("、")}`);
  log(`路線の数: ${lines.length}`);
  const kinds = new Map<string, number>();
  for (const b of built) {
    const k = [...new Set(b.members.map((m) => m.kind))].sort().join("+");
    kinds.set(k, (kinds.get(k) ?? 0) + 1);
  }
  log(`鉄道区分（N02_001）の内訳: ${[...kinds].map(([k, v]) => `${k}=${v}`).join(", ")}`);
  log("  （11 普通鉄道JR、12 普通鉄道、13 鋼索鉄道、14 懸垂式鉄道、15 跨座式鉄道、16 案内軌条式鉄道、17 無軌条鉄道、21 軌道、22 懸垂式モノレール、23 跨座式モノレール、24 案内軌条式、25 浮上式）");
  log("  このデータは「同じ駅名で 600m 以内」なら会社が違っても1駅にまとめている（例: 新宿は JR・小田急・京王・メトロ・都営で1駅）。");

  // 同名で別駅として残したもの
  const sameName = new Map<string, Built[]>();
  for (const b of built) {
    let a = sameName.get(b.name);
    if (!a) sameName.set(b.name, (a = []));
    a.push(b);
  }
  const dup = [...sameName].filter(([, a]) => a.length > 1);
  const dupSamePref = dup.filter(([, a]) => new Set(a.map((b) => b.pref)).size < a.length);
  log("");
  log(`== 同名で別駅として残したもの: ${dup.length} 名、${dup.reduce((n, [, a]) => n + a.length, 0)} 駅（同じ都道府県の中で同名: ${dupSamePref.length} 名） ==`);
  for (const [name, a] of dupSamePref) {
    log(`${name}`);
    for (const b of a) log(`  ${b.id} ${PREF_NAMES[b.pref]} ${b.muni}: ${b.lineKeys.map((k) => k.replace("\t", " ")).join(" / ")}`);
  }

  // 名前は違うが近い駅
  log("");
  const near: string[] = [];
  const order = built.map((_, i) => i).sort((a, b) => built[a].lon - built[b].lon);
  for (let x = 0; x < order.length; x++) {
    const a = built[order[x]];
    for (let y = x + 1; y < order.length; y++) {
      const b = built[order[y]];
      if (b.lon - a.lon > 0.005) break;
      if (Math.abs(a.lat - b.lat) > 0.004) continue;
      const d = distM([a.lon, a.lat], [b.lon, b.lat]);
      if (d <= 50 && a.name !== b.name) near.push(`${a.name} - ${b.name}（${Math.round(d)}m）`);
    }
  }
  log(`== 名前が違い、50m 以内にある駅の組: ${near.length} 組（統合はしていない。地図では表示の位置だけ少し離す）==`);
  near.forEach((s) => log(`  ${s}`));
  log("");
  log(`グループコード（N02_005g）が同じで駅名が違う組: ${mixedGroups.length} 件`);
  mixedGroups.forEach((s) => log(`  ${[...s].join(" / ")}`));
  log("");
  log(`== どの市区町村ポリゴンにも入らず、最寄りに寄せた駅: ${snapped.length} ==`);
  snapped.forEach((s) => log(`  ${s}`));

  // 線路
  const railsRaw = loadRails();
  const rails = chainLines(railsRaw)
    .map((l) => simplifyLine(l, RAIL_TOL_M))
    .filter((l) => l.length >= 2);
  log("");
  log(`線路: 元 ${railsRaw.length} 本 → つないで ${rails.length} 本、${rails.reduce((n, l) => n + l.length, 0)} 点（許容誤差 ${RAIL_TOL_M}m）`);
  lap("線路");

  // 川
  const rivers = loadRivers();
  log(`川（Natural Earth 10m、日本のあたり）: ${rivers.names.length} 本（${rivers.lines.reduce((n, l) => n + l.length, 0)} 点）`);
  log("  → 粗すぎるため地図データには入れない（理由は tools/README.md）");

  // 地図の範囲: 陸地・駅・線路が入る範囲に余白を足し、外側へ 0.01 度単位に丸める
  const ext: BBoxT = [Infinity, Infinity, -Infinity, -Infinity];
  const grow = (p: Pt) => {
    if (p[0] < ext[0]) ext[0] = p[0];
    if (p[1] < ext[1]) ext[1] = p[1];
    if (p[0] > ext[2]) ext[2] = p[0];
    if (p[1] > ext[3]) ext[3] = p[1];
  };
  land.rings.forEach((r) => r.forEach(grow));
  rails.forEach((l) => l.forEach(grow));
  stations.forEach((s) => grow([s.lon, s.lat]));
  const bbox: BBox = [
    Math.floor((ext[0] - BBOX_PAD) * 100) / 100,
    Math.floor((ext[1] - BBOX_PAD) * 100) / 100,
    Math.ceil((ext[2] + BBOX_PAD) * 100) / 100,
    Math.ceil((ext[3] + BBOX_PAD) * 100) / 100,
  ];
  log("");
  log(`地図の範囲: 経度 ${bbox[0]}〜${bbox[2]}、緯度 ${bbox[1]}〜${bbox[3]}`);
  const mapFile: MapFile = {
    v: 1,
    bbox,
    q: Q,
    land: land.rings.map((r) => encodePath(r, bbox, Q)),
    rails: rails.map((l) => encodePath(l, bbox, Q)),
    rivers: [],
  };
  fs.writeFileSync(path.join(OUT_PUBLIC, "map.json"), JSON.stringify(mapFile));

  // 陸地に入らない駅（間引いた後の陸地で判定。輪の範囲で候補を絞る）
  log("");
  const landBoxes = land.rings.map((r) => bboxOf(r));
  const onLand = (p: Pt) => {
    let w = 0;
    land.rings.forEach((r, k) => {
      const b = landBoxes[k];
      if (p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3]) w += windingNumber([r], p);
    });
    return w !== 0;
  };
  const offLand = stations.filter((s) => !onLand([s.lon, s.lat]));
  log(`== 間引いた陸地の外（海の上）に見える駅: ${offLand.length} ==`);
  offLand.forEach((s) => log(`  ${s.name} (${s.lat}, ${s.lon})`));
  for (const name of ["お台場海浜公園", "台場", "羽田空港第1・第2ターミナル", "舞浜", "海芝浦", "新木場", "八景島", "関西空港", "中部国際空港"]) {
    const s = stations.filter((x) => x.name === name);
    log(`  確認: ${name} → ${s.length ? s.map((x) => (onLand([x.lon, x.lat]) ? "陸上" : "海上")).join(",") : "該当なし"}`);
  }
  lap("陸地に入らない駅");

  // 容量
  log("");
  log("== 生成物の容量 ==");
  for (const f of ["stations.json", "map.json"]) {
    const b = fs.readFileSync(path.join(OUT_PUBLIC, f));
    log(`  public/data/${f}: ${(b.length / 1024).toFixed(1)} KB（gzip ${(zlib.gzipSync(b, { level: 9 }).length / 1024).toFixed(1)} KB）`);
  }

  // 間引きでできた線分の交差の場所（多いので、画面には出さずレポートにだけ書く）
  report.push("", `== 陸地の間引きでできた線分の交差: ${land.crossings.length} か所（緯度, 経度）==`, ...land.crossings);
  fs.writeFileSync(path.join(OUT_DEBUG, "stations-report.txt"), report.join("\n") + "\n");
  drawDebug(land.rings, rails, rivers.lines, stations, [...bbox]);
  lap("確認用の画像");
  console.log(`ピークのメモリ（RSS 最大）: ${(process.resourceUsage().maxRSS / 2 ** 20).toFixed(2)} GiB`);
  console.log("tools/out/stations-report.txt と tools/out/map-debug.png を書き出しました");
}

// ---------------------------------------------------------------- 確認用の画像
function drawDebug(land: Pt[][], rails: Pt[][], rivers: Pt[][], stations: Station[], full: BBoxT): void {
  const palette: Palette = [
    [170, 205, 230, 255], // 0 海
    [240, 234, 214, 255], // 1 陸
    [150, 150, 150, 255], // 2 線路
    [60, 120, 200, 255], // 3 川
    [200, 40, 40, 255], // 4 駅
    [30, 30, 30, 255], // 5 枠
    [255, 255, 255, 255], // 6 区切り
  ];
  const W = 1200;
  const views: { bbox: BBoxT; h: number }[] = [];
  const heightOf = (b: BBoxT) => {
    const kLat = 1 / Math.cos((((b[1] + b[3]) / 2) * Math.PI) / 180);
    return Math.round(((b[3] - b[1]) * W * kLat) / (b[2] - b[0]));
  };
  views.push({ bbox: full, h: heightOf(full) });
  const city: BBoxT = [139.62, 35.56, 139.92, 35.76];
  views.push({ bbox: city, h: heightOf(city) });
  const gap = 8;
  const H = views.reduce((n, v) => n + v.h, 0) + gap;
  const img = createIndexed(W, H, 0);
  let oy = 0;
  for (const [vi, v] of views.entries()) {
    const sx = W / (v.bbox[2] - v.bbox[0]);
    const sy = v.h / (v.bbox[3] - v.bbox[1]);
    const tx = (p: Pt): [number, number] => [(p[0] - v.bbox[0]) * sx, oy + (v.bbox[3] - p[1]) * sy];
    // 陸地は表示範囲だけ塗る
    const sub = createIndexed(W, v.h, 0);
    fillPolygons(sub, land.map((r) => r.map((p) => { const q = tx(p); return [q[0], q[1] - oy] as [number, number]; })), 1);
    img.data.set(sub.data, oy * W);
    const inView = (y: number) => y >= oy && y < oy + v.h;
    const line = (l: Pt[], c: number) => {
      for (let i = 1; i < l.length; i++) {
        const a = tx(l[i - 1]);
        const b = tx(l[i]);
        if (!inView(a[1]) && !inView(b[1])) continue;
        if ((a[0] < 0 && b[0] < 0) || (a[0] > W && b[0] > W)) continue;
        // 表示範囲の外に描かないように1点ずつ確かめる
        const n = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]), 1);
        for (let k = 0; k <= n; k++) {
          const x = a[0] + ((b[0] - a[0]) * k) / n;
          const y = a[1] + ((b[1] - a[1]) * k) / n;
          if (inView(y)) setPixel(img, x, y, c);
        }
      }
    };
    rivers.forEach((l) => line(l, 3));
    rails.forEach((l) => line(l, 2));
    const dot = vi === 0 ? 2 : 4;
    for (const s of stations) {
      const [x, y] = tx([s.lon, s.lat]);
      if (!inView(y)) continue;
      fillRect(img, Math.round(x) - (dot >> 1), Math.round(y) - (dot >> 1), dot, dot, 4);
    }
    if (vi === 0) {
      // 拡大図の範囲を枠で示す
      const a = tx([city[0], city[3]]);
      const b = tx([city[2], city[1]]);
      drawLine(img, a[0], a[1], b[0], a[1], 5);
      drawLine(img, a[0], b[1], b[0], b[1], 5);
      drawLine(img, a[0], a[1], a[0], b[1], 5);
      drawLine(img, b[0], a[1], b[0], b[1], 5);
    }
    oy += v.h;
    if (vi === 0) {
      fillRect(img, 0, oy, W, gap, 6);
      oy += gap;
    }
  }
  writePng(path.join(OUT_DEBUG, "map-debug.png"), img, palette);
}

main();
