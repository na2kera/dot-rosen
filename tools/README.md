# tools/

データ生成などの Node スクリプト。TypeScript は `tools/run.mjs` が esbuild でまとめてから実行する。

| コマンド | 内容 |
|---|---|
| `pnpm data:build` | `tools/build-stations.ts`。駅データ・地図データ（全国）を `public/data/` に作り直す。ヒープを 12GB まで使えるようにして動かす（下の「駅データの作り方」） |
| `pnpm font:build` | `tools/build-font.ts`。点データのフォントと woff2 を `public/fonts/` に作り直す（駅名の文字を使うので `data:build` の後に実行） |
| `pnpm sprites:sheet` | `tools/sprites-sheet.ts`。電車のパーツの確認用一覧を `tools/out/sprites/` に出す（拡大ページは `review/`） |
| `pnpm parts:audit` | `tools/parts-audit.ts`。顔と側面の全パーツで、選択肢を変えても絵がほとんど変わらない組み合わせを `tools/out/sprites/parts-audit.md` と `parts-audit.png` に出す（`sprites:sheet` のあとに実行）|
| `node tools/run.mjs tools/issue3-sheet.ts` | Issue #3 の前面窓の比較画像を `tools/out/sprites/issue3-*.png` に出す（`sprites:sheet` のあとに実行）|
| `pnpm sprites:bench` | `tools/bench-sprites.ts`。顔1つ・側面2両・白黒変換の時間を、新しいプロセスで 7 回測る |
| `pnpm print:bench` | `tools/bench-print.ts`。`POST /api/print` の計算（本文の検査、路線データの検査、カードの描画、生データ）の時間を、新しいプロセスで 7 回測る |
| `pnpm printer:fake` | `tools/fake-printer.ts`。プリンタの代わりに claim → rows → done を回し、受け取った画像を `tools/out/printed/` に PNG（と生データ .bin）で保存する。`PRINTER_TOKEN=... pnpm printer:fake --url http://127.0.0.1:5182 --once`。`--fail <理由>` で失敗の報告、`--no-done` で報告しない |
| `pnpm raster:png` | `tools/raster-to-png.ts`。プリンタ用の生データ（48 × 高さ バイト）を PNG にする。`pnpm raster:png <入力.bin> [出力.png] [--scale 2]` |
| `pnpm poster:build --url <URL>` | `tools/poster.ts`。イベント会場に貼る A4 横のポスター（3508×2480、300dpi）を `tools/out/poster/poster-a4-landscape.png` に出す（`--out` で変更）。QR に会場コード入りの URL が入るので、出力はコミットしない |

### サーバーの確認用の開発サーバー

ほかの開発サーバーとローカルの D1（`.wrangler/`）を取り合わないよう、`tools/dev-api.vite.config.ts` で D1 の置き場所を一時ディレクトリにして起動する。

```sh
S=$(mktemp -d)
volta run --node 22.23.2 pnpm exec wrangler d1 migrations apply dot-rosen --local --persist-to $S
DOT_ROSEN_STATE=$S DEV_ADMIN_PASSWORD=dev-admin DEV_PRINTER_TOKEN=dev-printer DEV_SESSION_SECRET=dev-session-secret \
  pnpm dev --port 5182 --strictPort --config tools/dev-api.vite.config.ts
# 別の端末で: PRINTER_TOKEN=dev-printer pnpm printer:fake --url http://127.0.0.1:5182
# 定期実行（掃除）を呼ぶ: curl "http://127.0.0.1:5182/cdn-cgi/handler/scheduled?cron=0+18+*+*+*"
```

生成物（`public/data/`、`public/fonts/`）はコミットする。元データ（`data-src/`）と確認用の出力（`tools/out/`）はコミットしない。

## 元データの取得

`data-src/` に次の配置で置く（どれもダウンロードしたファイルをそのまま置く。展開しない）。

```
data-src/n02/N02-25_GML.zip
data-src/n03/N03-20250101_01_GML.zip   … 01〜47 の全都道府県
data-src/ne/ne_10m_rivers_lake_centerlines.geojson
data-src/ne/ne_10m_lakes.geojson
```

```sh
mkdir -p data-src/n02 data-src/n03 data-src/ne
curl -L -o data-src/n02/N02-25_GML.zip https://nlftp.mlit.go.jp/ksj/gml/data/N02/N02-25/N02-25_GML.zip
for p in $(seq -w 1 47); do
  curl -L -o data-src/n03/N03-20250101_${p}_GML.zip https://nlftp.mlit.go.jp/ksj/gml/data/N03/N03-2025/N03-20250101_${p}_GML.zip
done
for f in ne_10m_rivers_lake_centerlines.geojson ne_10m_lakes.geojson; do
  curl -L -o data-src/ne/$f https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/$f
done
```

## ライセンス

| データ | 使い方 | ライセンス | 配布ページ |
|---|---|---|---|
| 国土数値情報 鉄道データ N02 2025年版（国土交通省） | 駅・線路 | CC BY 4.0（2020年以降のデータ） | https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html |
| 国土数値情報 行政区域データ N03 2025年版（国土交通省） | 都道府県の判定・陸地 | CC BY 4.0 | https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2025.html |
| Natural Earth 10m 河川・湖 | 試しただけで使っていない | パブリックドメイン | https://www.naturalearthdata.com/ |
| DotGothic16 | 画面と印刷の文字 | SIL OFL 1.1（`assets-src/fonts/OFL.txt`） | https://fonts.google.com/specimen/DotGothic16 |

- 国土数値情報の「河川」W05 と「海岸線」C23 は非商用限定なので使わない。
- アプリに出す出典の表記は `shared/attribution.ts`。
- 測量法: N03 の配布ページには「測量法に基づく国土地理院長承認（複製）R 6JHf 503」とある（配布元の表示で、このアプリが受けた承認ではない）。
  N02 の配布ページに承認番号は見当たらないが、原典に国土地理院「数値地図25000（空間データ基盤）」「電子地形図（タイル）」が挙げられている。
  加工して公開するときに承認（測量法第29条の複製・第30条の使用）が要るかどうかは確認できていない（Issue #8）。
  確認できるまで、地図データ（`public/data/`）の更新や公開先の追加はしない。

## 駅データの作り方（build-stations.ts）

- 駅の形状（ホームの線）の長さの中点を代表点にする。
- 全国の駅を、グループコード（N02_005g）が同じもの、および同じ駅名で代表点が 600m 以内のもの（連鎖）でまとめる。
  位置はまとめた代表点の平均。鉄道の種類（N02_001）は全部使う（路面電車・ケーブルカー・モノレールなども）。
- 都道府県は N03 の市区町村ポリゴンで判定する。どのポリゴンにも入らない駅は 3km 以内の最寄りの市区町村に寄せる
  （探す範囲は緯度・経度で別々に求める）。それでも決まらない駅があれば生成を失敗させる。
- 駅の ID は `s` + まとめた中で最小のグループコード（首都圏だけだったころの ID はすべて残っている。`tests/stations.test.ts`）。
- 陸地は、全国の市区町村ポリゴンから、逆向きに2回出る辺（隣との境界）を消して外周だけを残す。
  一度に全部の辺を表に入れると大きすぎるので、県ごとに県内の境界を消してから、県どうしの境界を消す。閉じない輪が出たら失敗させる。
- 陸地の間引きは場所によって細かさを変える。前の地図の範囲（経度 138.6〜141.0、緯度 34.8〜36.4）と、
  駅から 1.5km 以内の頂点は 15m（3,000㎡ 未満の陸地は捨てる）、それ以外は 40m（0.1㎢ 未満は捨てる）。
  捨てるかどうかは間引く前の面積で決める。
- 間引いて 1/100000 度に丸めた陸地を確かめる（`tools/lib/land.ts` の `findLandProblems`）。
  間引きで点が3つ未満・面積が元の半分未満になった、向きが変わった、ほかの輪との入れ子が変わった（穴が外周の外に出たなど。
  原因になった輪も含む）輪があれば、許容誤差を半分にしてやり直す（最大 4 回。それでも残れば失敗させる）。
  点が 5,000 以下の輪は輪全体、それより大きい輪は問題の場所から 2km 以内の頂点だけを細かくする。
  間引きでできる線分の交差（元のデータにもともとある交差は除く）は、数と場所（レポートの最後）を出すだけでやり直さない。
  全国で約 1,500 か所あり、直そうとすると点が 2.5 倍に増えても収束しなかったため。ずれるのは許容誤差の幅の細い部分だけで、
  首都圏だけだったころの地図データにも 74 か所あった。
- 地図の範囲は、陸地・駅・線路が入る範囲に 0.05 度の余白を足し、外側へ 0.01 度単位に丸めたもの。
- 線路は端点でつないでから 40m の許容誤差で間引く。
- 座標は 1/100000 度単位の整数の差分で保存する（`shared/geo/map-data.ts`）。
- 手元の Mac では 2 分ほどかかり、ヒープを 7.4GB ほど使う（県どうしの境界を消すところ）。
  `pnpm data:build` は Node の `--max-old-space-size=12000` を付けて動かす。メモリが 16GB 以上ある機械で動かすこと。

## 川について

Natural Earth 10m の範囲内の川は利根川1本（60点）だけで、多摩川・荒川・江戸川・隅田川・相模川が無く、
形も粗いため地図データには入れていない（`map.json` の `rivers` は空。確認用画像には参考として青線で描く）。
国土数値情報の W05 は非商用限定のため使えない。地球地図日本（国土地理院）は国土地理院コンテンツ利用規約
（公共データ利用規約 PDL1.0）の対象と読めるが、測量法による制約の有無を確認できていないため使っていない。

## 確認用の出力（tools/out/、コミットしない）

- `stations-report.txt`: 都県別の駅数、統合前後の数、同名で別駅として残したもの、国の集計との比較など
- `map-debug.png`: 全体図と都心部の拡大図
- `font-coverage.txt`: フォントに無い文字、点の判定が食い違った文字
- `sprites/`: 電車の確認用一覧（parts-face / parts-side / random-color / random-mono-light・bold / v2-compare / logos / print-test-*）、`ink-report.txt`（64×64 の黒の割合）
