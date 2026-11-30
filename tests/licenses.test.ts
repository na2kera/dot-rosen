// 画面に入るソフトウェアのライセンス一覧に、足りない全文を補う処理（tools/vite-licenses.ts）の試験。
import { describe, expect, it } from "vitest";
import { addLicenseText, LICENSES_FILE } from "../tools/vite-licenses.ts";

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
    expect(() => addLicenseText(LIST, "qrcode", "TEXT\n")).toThrow("が無い");
  });

  it("もう本文があれば投げる（二重に入れない）", () => {
    expect(() => addLicenseText(LIST, "react", "TEXT\n")).toThrow("もう本文がある");
  });

  it("ファイル名は / で始まらない", () => {
    expect(LICENSES_FILE).toBe("licenses.txt");
  });
});
