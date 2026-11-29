// 駅データと地図データ（public/data/ 以下）の型と読み込み。
// tools/build-stations.ts が作り、画面と Worker が読む。

/** 都道府県コード（JIS X 0401）。1 北海道 〜 47 沖縄県 */
export type PrefCode =
  | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24
  | 25 | 26 | 27 | 28 | 29 | 30 | 31 | 32 | 33 | 34 | 35 | 36 | 37 | 38 | 39 | 40 | 41 | 42 | 43 | 44 | 45 | 46 | 47;

export const PREF_NAMES: Record<PrefCode, string> = {
  1: "北海道",
  2: "青森県",
  3: "岩手県",
  4: "宮城県",
  5: "秋田県",
  6: "山形県",
  7: "福島県",
  8: "茨城県",
  9: "栃木県",
  10: "群馬県",
  11: "埼玉県",
  12: "千葉県",
  13: "東京都",
  14: "神奈川県",
  15: "新潟県",
  16: "富山県",
  17: "石川県",
  18: "福井県",
  19: "山梨県",
  20: "長野県",
  21: "岐阜県",
  22: "静岡県",
  23: "愛知県",
  24: "三重県",
  25: "滋賀県",
  26: "京都府",
  27: "大阪府",
  28: "兵庫県",
  29: "奈良県",
  30: "和歌山県",
  31: "鳥取県",
  32: "島根県",
  33: "岡山県",
  34: "広島県",
  35: "山口県",
  36: "徳島県",
  37: "香川県",
  38: "愛媛県",
  39: "高知県",
  40: "福岡県",
  41: "佐賀県",
  42: "長崎県",
  43: "熊本県",
  44: "大分県",
  45: "宮崎県",
  46: "鹿児島県",
  47: "沖縄県",
};

export const PREF_CODES = Object.keys(PREF_NAMES).map(Number) as PrefCode[];

export type LineInfo = {
  /** 路線名（例: 山手線） */
  name: string;
  /** 運営会社（例: 東日本旅客鉄道） */
  operator: string;
};

export type Station = {
  /** 作り直しても変わりにくい ID（"s" + 統合した駅の中で最小のグループコード） */
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** StationsFile.lines の番号 */
  lines: number[];
  pref: PrefCode;
};

/** public/data/stations.json */
export type StationsFile = {
  v: 1;
  lines: LineInfo[];
  stations: Station[];
};

/** [最小経度, 最小緯度, 最大経度, 最大緯度] */
export type BBox = readonly [number, number, number, number];

/**
 * public/data/map.json
 * 各線は整数の配列 [x0, y0, dx1, dy1, dx2, dy2, ...]。
 * x = round((経度 - bbox[0]) * q)、y = round((緯度 - bbox[1]) * q)。2点目以降は前の点との差。
 */
export type MapFile = {
  v: 1;
  bbox: BBox;
  q: number;
  /** 陸地の輪郭（閉じた多角形。内側の穴は逆回り。nonzero で塗る） */
  land: number[][];
  /** 実在路線の線路 */
  rails: number[][];
  /** 大きな川（無ければ空） */
  rivers: number[][];
};

/** 経度・緯度を交互に並べた配列 [経度0, 緯度0, 経度1, 緯度1, ...] */
export type LonLatPath = Float64Array;

export type MapData = {
  bbox: BBox;
  land: LonLatPath[];
  rails: LonLatPath[];
  rivers: LonLatPath[];
};

export const STATIONS_PATH = "/data/stations.json";
export const MAP_PATH = "/data/map.json";

/** 経度・緯度の列を整数の差分に変換する（tools 用）。連続する同じ点は省く。 */
export function encodePath(coords: readonly (readonly [number, number])[], bbox: BBox, q: number): number[] {
  const out: number[] = [];
  let px = 0;
  let py = 0;
  for (let i = 0; i < coords.length; i++) {
    const x = Math.round((coords[i][0] - bbox[0]) * q);
    const y = Math.round((coords[i][1] - bbox[1]) * q);
    if (out.length === 0) out.push(x, y);
    else if (x !== px || y !== py) out.push(x - px, y - py);
    else continue;
    px = x;
    py = y;
  }
  return out;
}

export function decodePath(enc: readonly number[], bbox: BBox, q: number): LonLatPath {
  const out = new Float64Array(enc.length);
  let x = 0;
  let y = 0;
  for (let i = 0; i < enc.length; i += 2) {
    x += enc[i];
    y += enc[i + 1];
    out[i] = bbox[0] + x / q;
    out[i + 1] = bbox[1] + y / q;
  }
  return out;
}

export function decodeMap(file: MapFile): MapData {
  if (file.v !== 1) throw new Error("地図データの版が違います");
  const dec = (paths: number[][]) => paths.map((p) => decodePath(p, file.bbox, file.q));
  return { bbox: file.bbox, land: dec(file.land), rails: dec(file.rails), rivers: dec(file.rivers) };
}

export function parseStations(file: StationsFile): StationsFile {
  if (file.v !== 1) throw new Error("駅データの版が違います");
  return file;
}
