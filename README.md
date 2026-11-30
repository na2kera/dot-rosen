# ドット路線メーカー

全国の実在の駅を選んで、自分だけの架空の路線と電車を作る、ドット絵の Web アプリです。
イベント会場では、作った路線を感熱プリンタで「路線カード」として印刷できます。

公開先: https://dot-rosen.na2kera.com

## 文書

- [仕様](docs/spec.md)
- [API とデータの取り決め](docs/api.md)
- [データ生成などの道具](tools/README.md)
- [プリンタのファーム](firmware/README.md)

## ライセンス

コードは [MIT License](LICENSE) です。次のものは MIT License の対象ではありません。

| 対象 | ライセンス |
|---|---|
| `assets-src/fonts/`、`public/fonts/`（DotGothic16 と、そこから作った `dotgothic16.bin`） | [SIL Open Font License 1.1](public/fonts/OFL.txt) |
| `public/data/`（駅・線路・陸地のデータ）、`tests/fixtures/kanto-station-ids.json`（駅の ID） | 国土数値情報（国土交通省）を加工して作成。元データは [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode.ja)。再配布するときは、出典・ライセンス・加工したことの表示など、元データの条件に従う |
| `worker-configuration.d.ts`（Wrangler が生成した型） | 一部は Apache License 2.0（ファイルの中に表記） |
| `firmware/include/root_ca.h` の証明書 | 各認証局が公開しているルート証明書 |

元データの一覧と配布ページは [tools/README.md の「ライセンス」](tools/README.md#ライセンス)にあります。
