// アプリに表示する出典の表記。
// 元データを変えたら、ここと tools/README.md を合わせて直す。

export const ATTRIBUTION_LINES: readonly string[] = [
  "駅・線路: 国土数値情報（鉄道データ）（国土交通省）を加工して作成",
  "陸地: 国土数値情報（行政区域データ）（国土交通省）を加工して作成",
  "フォント: DotGothic16（SIL Open Font License 1.1）",
];

/** 1行にまとめた出典の表記 */
export const ATTRIBUTION_TEXT = ATTRIBUTION_LINES.join(" / ");

/** CC BY 4.0 の本文（日本語） */
const CC_BY_4_URL = "https://creativecommons.org/licenses/by/4.0/legalcode.ja";

/** 駅のデータの出典（路線のページにも出す） */
export const STATION_SOURCE = {
  name: "国土数値情報（鉄道データ）",
  license: "CC BY 4.0",
  url: "https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html",
  licenseUrl: CC_BY_4_URL,
} as const;

/** 出典の配布ページとライセンスの本文 */
export const ATTRIBUTION_SOURCES = [
  STATION_SOURCE,
  {
    name: "国土数値情報（行政区域データ）",
    license: "CC BY 4.0",
    url: "https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2025.html",
    licenseUrl: CC_BY_4_URL,
  },
  { name: "DotGothic16", license: "SIL OFL 1.1", url: "https://fonts.google.com/specimen/DotGothic16", licenseUrl: "/fonts/OFL.txt" },
] as const;

/** 画面に入るソフトウェアのライセンス一覧。ビルドのときに作る（tools/vite-licenses.ts）ので、開発サーバーには無い */
export const LICENSES_PATH = "/licenses.txt";

/** QR コードの商標の表記 */
export const QR_TRADEMARK = "QRコードは株式会社デンソーウェーブの登録商標です";
