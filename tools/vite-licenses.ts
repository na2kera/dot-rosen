// 画面に入るソフトウェアのライセンス一覧（/licenses.txt）に、Vite が書き出せない全文を補う。
// 一覧は build.license（vite.config.ts）が作る。qrcode-generator は配布物にライセンスのファイルが無く、見出しだけになるため。
import type { Plugin } from "vite";
import { LICENSES_PATH } from "../shared/attribution.ts";

/** build.license の fileName（先頭の / は付けない） */
export const LICENSES_FILE = LICENSES_PATH.slice(1);

/** qrcode-generator のライセンス。著作権表示は配布物のソース（dist/qrcode.mjs）の先頭にあるもの */
const QRCODE_GENERATOR = `MIT License

QR Code Generator for JavaScript
Copyright (c) 2009 Kazuhiko Arase
URL: http://www.d-project.com/

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

/** 一覧の中の見出し（例: 「## qrcode-generator - 2.0.4 (MIT)」）の後ろに全文を入れる。見出しが 1 つでない・もう本文があるときは投げる */
export function addLicenseText(list: string, name: string, text: string): string {
  // 同じ名前で版の違うものがあると項目が分かれる。片方だけに入れて済ませないよう、1 つのときだけ進める
  const found = `\n${list}`.split(`\n## ${name} - `).length - 1;
  if (found !== 1) throw new Error(`ライセンスの一覧に「## ${name}」が ${found} 個ある（1 個のはず）`);
  const start = `\n${list}`.indexOf(`\n## ${name} - `);
  const headEnd = (list + "\n").indexOf("\n", start);
  const next = list.indexOf("\n## ", headEnd);
  const end = next < 0 ? list.length : next;
  if (list.slice(headEnd, end).trim() !== "") throw new Error(`ライセンスの一覧の「## ${name}」には、もう本文がある`);
  return `${list.slice(0, headEnd)}\n\n${text}${list.slice(end)}`;
}

/** 一覧を作る環境（画面）だけに付ける */
export function licensesPlugin(): Plugin {
  return {
    name: "dot-rosen-licenses",
    enforce: "post",
    applyToEnvironment: (env) => env.name === "client",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const f = bundle[LICENSES_FILE];
        if (f?.type !== "asset") throw new Error(`ライセンスの一覧（${LICENSES_FILE}）が無い`);
        f.source = addLicenseText(String(f.source), "qrcode-generator", QRCODE_GENERATOR);
      },
    },
  };
}
