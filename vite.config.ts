import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import { LICENSES_FILE, licensesPlugin } from "./tools/vite-licenses.ts";

// 画面（React）と Worker（worker/index.ts）を1つの Vite で扱う。
// 開発サーバー上でも Worker は workerd の中で動き、ローカルの D1 が使える。
export default defineConfig({
  plugins: [react(), cloudflare(), licensesPlugin()],
  // 画面に入るソフトウェアのライセンス一覧（/licenses.txt）を書き出す
  environments: { client: { build: { license: { fileName: LICENSES_FILE } } } },
});
