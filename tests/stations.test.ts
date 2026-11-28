import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeMap, PREF_CODES, PREF_NAMES, type MapFile, type PrefCode, type StationsFile } from "../shared/geo/map-data.ts";

const read = <T>(p: string): T => JSON.parse(fs.readFileSync(new URL(`../public/data/${p}`, import.meta.url), "utf8")) as T;
const st = read<StationsFile>("stations.json");
const prefOf = (name: string) => Number(Object.entries(PREF_NAMES).find(([, n]) => n === name)![0]) as PrefCode;

describe("駅データ", () => {
  it("件数が妥当（全国。同名で 600m 以内の駅は会社が違っても1駅）", () => {
    expect(st.v).toBe(1);
    expect(st.stations.length).toBeGreaterThan(8_500);
    expect(st.stations.length).toBeLessThan(9_500);
  });

  it("ID が重複しない", () => {
    const ids = st.stations.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^s\d{6}$/);
  });

  it("首都圏だけだったころの駅 ID がすべて残っている（保存済みの路線が壊れない）", () => {
    const old = JSON.parse(fs.readFileSync(new URL("./fixtures/kanto-station-ids.json", import.meta.url), "utf8")) as string[];
    expect(old.length).toBe(1564);
    const ids = new Set(st.stations.map((s) => s.id));
    expect(old.filter((id) => !ids.has(id))).toEqual([]);
  });

  it("主要駅がその都道府県に1件ずつある", () => {
    for (const [name, pref] of [
      ["新宿", "東京都"],
      ["東京", "東京都"],
      ["横浜", "神奈川県"],
      ["大宮", "埼玉県"],
      ["千葉", "千葉県"],
      ["大阪", "大阪府"],
      ["名古屋", "愛知県"],
      ["博多", "福岡県"],
      ["札幌", "北海道"],
      ["仙台", "宮城県"],
      ["広島", "広島県"],
    ] as const) {
      expect(st.stations.filter((s) => s.name === name && s.pref === prefOf(pref)).length, `${pref} ${name}`).toBe(1);
    }
  });

  it("新宿は会社を問わず1駅にまとまっている", () => {
    const shinjuku = st.stations.find((s) => s.name === "新宿")!;
    const ops = new Set(shinjuku.lines.map((i) => st.lines[i].operator));
    for (const op of ["東日本旅客鉄道", "小田急電鉄", "京王電鉄", "東京地下鉄", "東京都"]) expect(ops.has(op), op).toBe(true);
  });

  it("全部の都道府県に駅がある", () => {
    for (const pc of PREF_CODES) expect(st.stations.some((s) => s.pref === pc), PREF_NAMES[pc]).toBe(true);
  });

  it("座標・都道府県・路線番号が範囲内", () => {
    for (const s of st.stations) {
      expect(s.lon).toBeGreaterThan(122.9);
      expect(s.lon).toBeLessThan(146);
      expect(s.lat).toBeGreaterThan(24);
      expect(s.lat).toBeLessThan(45.6);
      expect(PREF_CODES).toContain(s.pref);
      expect(s.lines.length).toBeGreaterThan(0);
      for (const i of s.lines) expect(st.lines[i]).toBeDefined();
      // 小数は5桁まで
      expect(Math.round(s.lat * 1e5) / 1e5).toBe(s.lat);
      expect(Math.round(s.lon * 1e5) / 1e5).toBe(s.lon);
    }
  });

  it("地図データを読み込め、陸地・線路・駅が地図の範囲に入る", () => {
    const file = read<MapFile>("map.json");
    const map = decodeMap(file);
    const [x0, y0, x1, y1] = map.bbox;
    // 範囲は 0.01 度単位
    for (const v of map.bbox) expect(Math.abs(v * 100 - Math.round(v * 100))).toBeLessThan(1e-6);
    expect(map.land.length).toBeGreaterThan(100);
    expect(map.rails.length).toBeGreaterThan(1000);
    for (const p of [...map.land, ...map.rails]) {
      expect(p.length % 2).toBe(0);
      for (let i = 0; i < p.length; i += 2) {
        expect(p[i]).toBeGreaterThanOrEqual(x0);
        expect(p[i]).toBeLessThanOrEqual(x1);
        expect(p[i + 1]).toBeGreaterThanOrEqual(y0);
        expect(p[i + 1]).toBeLessThanOrEqual(y1);
      }
    }
    for (const s of st.stations) {
      expect(s.lon).toBeGreaterThanOrEqual(x0);
      expect(s.lon).toBeLessThanOrEqual(x1);
      expect(s.lat).toBeGreaterThanOrEqual(y0);
      expect(s.lat).toBeLessThanOrEqual(y1);
    }
  });
});
