// 画面の地図（src/map）と駅の検索（src/data）の試験。
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeMap, PREF_NAMES, type MapFile, type StationsFile } from "../shared/geo/map-data.ts";
import { createIndexed } from "../shared/pix/index.ts";
import { buildStationIndex, normalizeForSearch, searchStations, stationDetail } from "../src/data/station-index.ts";
import { originOf, zoomAround, zoomToFit, type Camera } from "../src/map/camera.ts";
import { hitTest, placeLabels } from "../src/map/hit.ts";
import { renderStatic } from "../src/map/raster.ts";
import {
  buildWorld,
  maxZoomFor,
  MIN_STATION_SEP,
  minStationSep,
  simplify,
  stationBounds,
  toLat,
  toWorldX,
  toWorldY,
} from "../src/map/world.ts";

const read = <T>(p: string): T => JSON.parse(fs.readFileSync(new URL(`../public/data/${p}`, import.meta.url), "utf8")) as T;
const stFile = read<StationsFile>("stations.json");
const mapData = decodeMap(read<MapFile>("map.json"));
const world = buildWorld(mapData, stFile.stations);

const viewAt = (lon: number, lat: number, z: number, w: number, h: number) => ({
  ox: Math.floor(toWorldX(lon) * z - w / 2),
  oy: Math.floor(toWorldY(lat) * z - h / 2),
  z,
});

describe("地図の描画", () => {
  it("矩形で切り取ってから塗っても、切り取らない描き方とドット単位で同じ", () => {
    for (const [lon, lat, z] of [
      [139.767, 35.681, 120],
      [139.767, 35.681, 900],
      [139.65, 35.45, 3000],
      [139.9, 35.6, 9000],
      [139.48, 35.31, 2500],
    ]) {
      const v = viewAt(lon, lat, z, 160, 300);
      const a = createIndexed(160, 300);
      const b = createIndexed(160, 300);
      renderStatic(a, world, v);
      renderStatic(b, world, v, { clip: false });
      expect(Buffer.from(a.data).equals(Buffer.from(b.data)), `${lon},${lat},${z}`).toBe(true);
    }
  });

  it("整数ドットずらして描くと、絵は形を変えずにずれるだけ（移動中にちらつかない）", () => {
    const W = 120;
    const H = 120;
    const v = viewAt(139.7, 35.68, 2700, W, H);
    const a = createIndexed(W, H);
    const b = createIndexed(W, H);
    renderStatic(a, world, v);
    renderStatic(b, world, { ...v, ox: v.ox + 7, oy: v.oy - 5 });
    // b の (x, y) は a の (x + 7, y − 5) と同じ地点
    for (let y = 5; y < H; y++) {
      for (let x = 0; x < W - 7; x++) {
        if (a.data[(y - 5) * W + x + 7] !== b.data[y * W + x]) throw new Error(`${x},${y}`);
      }
    }
  });

  it("陸と海の両方が描かれる（東京湾のあたり）", () => {
    const img = createIndexed(100, 100);
    renderStatic(img, world, viewAt(139.85, 35.55, 400, 100, 100));
    const set = new Set(img.data);
    expect(set.has(0)).toBe(true);
    expect(set.has(1)).toBe(true);
  });

  it("陸地を断片に分けて描いても、分けずに描いた絵とドット単位で同じ", () => {
    const whole = buildWorld(mapData, stFile.stations, { splitLand: false });
    const pieces = (w: typeof world) => w.lods.reduce((n, l) => n + l.land.length, 0);
    expect(pieces(world)).toBeGreaterThan(pieces(whole));
    for (const [lon, lat, z] of [
      [137.5, 36.5, 14],
      [139.767, 35.681, 120],
      [139.65, 35.45, 3000],
      [139.9, 35.6, 9000],
      [135.5, 34.69, 1500],
      [141.35, 43.07, 5000],
      [127.68, 26.21, 2500],
      [130.4, 33.59, 400],
    ]) {
      const v = viewAt(lon, lat, z, 180, 320);
      const a = createIndexed(180, 320);
      const b = createIndexed(180, 320);
      renderStatic(a, world, v);
      renderStatic(b, whole, v);
      expect(Buffer.from(a.data).equals(Buffer.from(b.data)), `${lon},${lat},${z}`).toBe(true);
    }
  });

  it("間引きは線分までの距離で測る（折り返した点を消さない）", () => {
    const out = simplify(Float64Array.from([0, 0, 100, 0, 1, 0]), 0.5);
    expect(Array.from(out)).toEqual([0, 0, 100, 0, 1, 0]);
  });
});

describe("駅の表示の位置", () => {
  it("どの2駅も MIN_STATION_SEP 以上離れている（元のデータで重なる駅も押し分けられる）", () => {
    expect(minStationSep(world.stationX, world.stationY)).toBeGreaterThanOrEqual(MIN_STATION_SEP);
  });

  it("首都圏の駅は動かさない", () => {
    stFile.stations.forEach((s, i) => {
      if (![11, 12, 13, 14].includes(s.pref)) return;
      expect(world.stationX[i], s.name).toBe(toWorldX(s.lon));
      expect(world.stationY[i], s.name).toBe(toWorldY(s.lat));
    });
  });

  it("重なっていた駅は、離したあと 1 ドットの差で区別できるまで拡大できる", () => {
    const maxZ = maxZoomFor(world);
    // 首都圏だけだったころ（約 123,500）とほぼ同じ
    expect(maxZ).toBeGreaterThan(110_000);
    expect(maxZ).toBeLessThan(140_000);
    const i = stFile.stations.findIndex((s) => s.name === "人吉");
    const j = stFile.stations.findIndex((s) => s.name === "人吉温泉");
    expect(i).toBeGreaterThanOrEqual(0);
    expect(j).toBeGreaterThanOrEqual(0);
    const d = Math.hypot(world.stationX[i] - world.stationX[j], world.stationY[i] - world.stationY[j]);
    expect(d * maxZ).toBeGreaterThan(20);
  });

  it("一番引いたとき、縦長・横長どちらの画面でも全部の駅が入る", () => {
    const box = stationBounds(world);
    for (const vp of [
      { w: 195, h: 422 },
      { w: 422, h: 195 },
      { w: 640, h: 480 },
    ]) {
      const z = zoomToFit(box, vp);
      const c: Camera = { cx: (box.minX + box.maxX) / 2, cy: (box.minY + box.maxY) / 2, z };
      const { ox, oy } = originOf(c, vp);
      for (let k = 0; k < world.stationX.length; k++) {
        const x = world.stationX[k] * z - ox;
        const y = world.stationY[k] * z - oy;
        expect(x >= 0 && x < vp.w && y >= 0 && y < vp.h, `${vp.w}x${vp.h} ${stFile.stations[k].name}`).toBe(true);
      }
    }
  });

  it("地図を動かせる範囲は、駅のない離島を含む地図データの範囲全体", () => {
    const box = stationBounds(world);
    expect(world.bounds.minX).toBeLessThan(box.minX);
    expect(world.bounds.maxX).toBeGreaterThan(box.maxX);
  });
});

describe("視点", () => {
  it("拡大しても、指の下の地点が動かない", () => {
    const vp = { w: 200, h: 300 };
    const c: Camera = { cx: toWorldX(139.7), cy: toWorldY(35.68), z: 2000 };
    // 指の下の地点（原点を切り捨てる前の式で求めた世界座標）
    const finger = { x: c.cx + (30 - vp.w / 2) / c.z, y: c.cy + (40 - vp.h / 2) / c.z };
    const before = { x: (30 + originOf(c, vp).ox) / c.z, y: (40 + originOf(c, vp).oy) / c.z };
    const c2 = zoomAround(c, vp, 5000, 30, 40);
    const after = { x: (30 + originOf(c2, vp).ox) / c2.z, y: (40 + originOf(c2, vp).oy) / c2.z };
    // 原点を整数にそろえるので、拡大の前後どちらでも、指の下の地点とのずれはその拡大度で1ドット未満
    expect(Math.abs(before.x - finger.x) * c.z).toBeLessThan(1);
    expect(Math.abs(before.y - finger.y) * c.z).toBeLessThan(1);
    expect(Math.abs(after.x - finger.x) * c2.z).toBeLessThan(1);
    expect(Math.abs(after.y - finger.y) * c2.z).toBeLessThan(1);
  });
});

describe("地図の投影（メルカトル）", () => {
  it("北緯 35.6 度では、前の投影（Y = −緯度）と値も傾きも同じ", () => {
    expect(toWorldY(35.6)).toBeCloseTo(-35.6, 12);
    const h = 1e-6;
    expect((toWorldY(35.6 + h) - toWorldY(35.6 - h)) / (2 * h)).toBeCloseTo(-1, 6);
  });

  it("首都圏の中では、前の投影との違いが 0.01 度未満", () => {
    for (let lat = 34.8; lat <= 36.4; lat += 0.1) expect(Math.abs(toWorldY(lat) + lat)).toBeLessThan(0.01);
  });

  it("緯度に戻すと元の値になる（日本の範囲）", () => {
    for (let lat = 20; lat <= 46; lat += 0.37) expect(toLat(toWorldY(lat))).toBeCloseTo(lat, 9);
  });

  it("形が崩れない（縦と横の縮尺が、どの緯度でも同じ）", () => {
    const h = 1e-6;
    for (const lat of [24.3, 26.2, 34.7, 35.6, 43.06, 45.4]) {
      // 経度 1 度の長さは cos(緯度) 倍の距離。世界座標の縦の傾きとの比が cos(緯度) になる
      const dy = Math.abs(toWorldY(lat + h) - toWorldY(lat - h)) / (2 * h);
      const dx = toWorldX(1) - toWorldX(0);
      expect(dx / dy).toBeCloseTo(Math.cos((lat * Math.PI) / 180), 6);
    }
  });
});

describe("駅のタップ", () => {
  const opts = { radius: 22, denseSep: 20, margin: 8, atMaxZoom: false };
  it("半径内で一番近い駅を選ぶ", () => {
    const pts = [
      { x: 100, y: 100 },
      { x: 160, y: 100 },
    ];
    expect(hitTest(pts, { x: 115, y: 110 }, opts)).toEqual({ kind: "station", index: 0 });
    expect(hitTest(pts, { x: 140, y: 100 }, opts)).toEqual({ kind: "station", index: 1 });
    expect(hitTest(pts, { x: 130, y: 140 }, opts)).toEqual({ kind: "none" });
  });

  it("密集していて区別できないときは選ばない（最大まで拡大していれば選ぶ）", () => {
    const pts = [
      { x: 100, y: 100 },
      { x: 110, y: 100 },
    ];
    // 2駅の間あたり（差が margin 未満）は区別できない
    expect(hitTest(pts, { x: 104, y: 100 }, opts)).toMatchObject({ kind: "dense", index: 0, sep: 10 });
    // 片方の真上なら選べる
    const wide = [
      { x: 100, y: 100 },
      { x: 116, y: 100 },
    ];
    expect(hitTest(wide, { x: 99, y: 100 }, opts)).toEqual({ kind: "station", index: 0 });
    expect(hitTest(wide, { x: 107, y: 100 }, opts)).toMatchObject({ kind: "dense" });
    // 点が重なるほど近いときは、いつも区別できない
    expect(hitTest(pts.map((p, i) => ({ x: p.x - i * 4, y: p.y })), { x: 100, y: 100 }, opts)).toMatchObject({ kind: "dense" });
    expect(hitTest(pts, { x: 101, y: 100 }, { ...opts, atMaxZoom: true })).toEqual({ kind: "station", index: 0 });
  });

  it("駅名は重ならないように置き、置けないものは出さない", () => {
    const placed = placeLabels(
      [
        { key: "a", x: 50, y: 50, w: 40, h: 20 },
        { key: "b", x: 52, y: 52, w: 40, h: 20 },
        { key: "c", x: 54, y: 50, w: 40, h: 20 },
        { key: "d", x: 52, y: 51, w: 40, h: 20 },
        { key: "e", x: 50, y: 52, w: 40, h: 20 },
      ],
      { w: 200, h: 200 },
      6,
    );
    for (let i = 0; i < placed.length; i++)
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i];
        const b = placed[j];
        expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false);
      }
    expect(placed[0].key).toBe("a");
    expect(placed.length).toBeLessThan(5);
  });
});

describe("駅の検索", () => {
  const index = buildStationIndex(stFile);
  it("漢字・かなの部分一致。完全一致が先頭", () => {
    const r = searchStations(index, "新宿");
    expect(r[0].station.name).toBe("新宿");
    expect(r.some((h) => h.station.name === "西新宿")).toBe(true);
    expect(searchStations(index, "ゲートウェイ")[0].station.name).toBe("高輪ゲートウェイ");
  });

  it("ヶとケ、カタカナとひらがなの違いを気にしない", () => {
    expect(normalizeForSearch("霞ケ関")).toBe(normalizeForSearch("霞ヶ関"));
    expect(searchStations(index, "霞ケ関").length).toBeGreaterThan(0);
  });

  it("同じ名前の別の駅は都道府県名と路線名で区別できる", () => {
    const r = searchStations(index, "小川町").filter((h) => h.station.name === "小川町");
    expect(r.length).toBe(2);
    expect(r[0].detail).not.toBe(r[1].detail);
  });

  it("全国の同名の駅も、都道府県名と路線名で全部区別できる", () => {
    const byName = new Map<string, string[]>();
    for (const s of stFile.stations) {
      if (!index.hasNamesake(s)) continue;
      const a = byName.get(s.name) ?? [];
      a.push(stationDetail(index, s));
      byName.set(s.name, a);
    }
    expect(byName.size).toBeGreaterThan(300);
    for (const [name, details] of byName) expect(new Set(details).size, name).toBe(details.length);
  });

  it("地図の中心を渡すと、一致の種類が同じものの中は近い順", () => {
    const matsuyama = { lon: 132.77, lat: 33.84 };
    const tokyo = { lon: 139.77, lat: 35.68 };
    // 「大手町」は東京にも松山にもある。近いほうが先頭
    const first = (c: typeof tokyo) => searchStations(index, "大手町", 30, c)[0].station;
    expect(first(matsuyama).name).toBe("大手町");
    expect(PREF_NAMES[first(matsuyama).pref]).toBe("愛媛県");
    expect(PREF_NAMES[first(tokyo).pref]).toBe("東京都");
    // 完全一致は、遠くても前方一致・部分一致より先（大阪から「新宿」）
    const r = searchStations(index, "新宿", 30, { lon: 135.5, lat: 34.69 });
    expect(r[0].station.name).toBe("新宿");
    // 部分一致の中は近い順（距離は経度の縮みを考えた平面近似。実装と同じ測り方）
    const partial = r.filter((h) => h.station.name !== "新宿" && !h.station.name.startsWith("新宿"));
    const kx = Math.cos((34.69 * Math.PI) / 180);
    const dists = partial.map((h) => Math.hypot((h.station.lon - 135.5) * kx, h.station.lat - 34.69));
    expect(partial.length).toBeGreaterThan(1);
    expect(dists).toEqual([...dists].sort((a, b) => a - b));
  });
});
