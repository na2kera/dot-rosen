// 画面に入るソフトウェアのライセンス一覧に、足りない全文を補う処理（tools/vite-licenses.ts）の試験。
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { addLicenseText, LICENSES_FILE, licensesPlugin } from "../tools/vite-licenses.ts";

const LIST = "# Licenses\n\n## qrcode-generator - 2.0.4 (MIT)\n\n## react - 19.3.1 (MIT)\n\nMIT License\n";

describe("ライセンス一覧の補い", () => {
  it("見出しだけの項目に全文を入れ、ほかの項目は変えない", () => {
    expect(addLicenseText(LIST, "qrcode-generator", "TEXT\n")).toBe(
      "# Licenses\n\n## qrcode-generator - 2.0.4 (MIT)\n\nTEXT\n\n## react - 19.3.1 (MIT)\n\nMIT License\n",
    );
  });

  it("最後の項目が見出しだけでも入る", () => {
    expect(addLicenseText("# L\n\n## a - 1.0.0 (MIT)\n", "a", "TEXT\n")).toBe("# L\n\n## a - 1.0.0 (MIT)\n\nTEXT\n");
  });

  it("見出しが無ければ投げる（名前の前方一致では当てない）", () => {
    expect(() => addLicenseText(LIST, "qrcode", "TEXT\n")).toThrow("0 個");
  });

  it("同じ名前の版違いが並んでいれば投げる", () => {
    const two = `${LIST}\n## qrcode-generator - 3.0.0 (MIT)\n`;
    expect(() => addLicenseText(two, "qrcode-generator", "TEXT\n")).toThrow("2 個");
  });

  it("末尾に改行が無くても、版が変わっても入る", () => {
    expect(addLicenseText("## a - 9.9.9 (MIT)", "a", "TEXT\n")).toBe("## a - 9.9.9 (MIT)\n\nTEXT\n");
  });

  it("もう本文があれば投げる（二重に入れない）", () => {
    expect(() => addLicenseText(LIST, "react", "TEXT\n")).toThrow("もう本文がある");
  });

  it("ファイル名は / で始まらない", () => {
    expect(LICENSES_FILE).toBe("licenses.txt");
  });
});

describe("補いのプラグイン", () => {
  type Bundle = Record<string, { type: string; source: string }>;
  const plugin = licensesPlugin();
  const run = (bundle: Bundle) => (plugin.generateBundle as unknown as { handler(o: unknown, b: Bundle): void }).handler({}, bundle);

  it("画面の環境だけに付く", () => {
    const apply = plugin.applyToEnvironment as unknown as (env: { name: string }) => boolean;
    expect(apply({ name: "client" })).toBe(true);
    expect(apply({ name: "dot_rosen" })).toBe(false);
  });

  it("一覧に qrcode-generator の著作権表示と MIT の全文を入れる", () => {
    const bundle: Bundle = { [LICENSES_FILE]: { type: "asset", source: LIST } };
    run(bundle);
    const out = bundle[LICENSES_FILE].source;
    expect(out).toContain("Copyright (c) 2009 Kazuhiko Arase");
    // 許諾と免責の文は、React の LICENSE（標準の MIT）と同じ
    const mit = readFileSync(path.resolve(import.meta.dirname, "../node_modules/react/LICENSE"), "utf8");
    expect(out).toContain(mit.slice(mit.indexOf("Permission is hereby granted")).trim());
  });

  it("一覧そのものが無ければ投げる", () => {
    expect(() => run({})).toThrow(LICENSES_FILE);
  });
});
