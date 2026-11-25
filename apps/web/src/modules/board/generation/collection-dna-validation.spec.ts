import { expect, it } from "vitest";
import { parseDnaTerms, validateCollectionDnaTerms, validateDnaTermField, type DnaTermField } from "./collection-dna-validation";

const empty = { fabrics: [], silhouettes: [], moodWords: [], signatureDetails: [] };

it.each<DnaTermField>(["fabrics", "silhouettes", "moodWords", "signatureDetails"])("%s 与服务端的 12 项、每项 64 字符边界一致", field => {
  const full = Array.from({ length: 12 }, () => "织".repeat(64));
  expect(validateCollectionDnaTerms({ ...empty, [field]: full })).toEqual({});
  expect(validateDnaTermField(field, [...full, "滚边"])).toContain("当前 13 项");
  expect(validateDnaTermField(field, ["短", "面".repeat(65)])).toContain("第 2 项最多 64 个字符，当前 65 个");
});

it("只切分约定的中英文逗号和换行，保留重复值、顺序以及上限外的全部条目", () => {
  const raw = " 棉 ，麻, 棉\r\n" + Array.from({ length: 12 }, (_, i) => `布${i}`).join("，") + "，  ";
  expect(parseDnaTerms(raw)).toEqual(["棉", "麻", "棉", ...Array.from({ length: 12 }, (_, i) => `布${i}`)]);
  expect(parseDnaTerms(" ，\n, ")).toEqual([]);
  expect(validateCollectionDnaTerms(empty)).toEqual({});
});

it("校验使用 trim 后的 UTF-16 长度；已有草稿的空条目和各字段错误均可定位", () => {
  expect(validateDnaTermField("fabrics", ["  " + "🧵".repeat(32) + "  "])).toBeUndefined();
  const issues = validateCollectionDnaTerms({ ...empty, fabrics: ["麻", "\t"], moodWords: ["🧵".repeat(33)] });
  expect(Object.keys(issues).sort()).toEqual(["fabrics", "moodWords"]);
  expect(issues.fabrics).toContain("第 2 项为空");
  expect(issues.moodWords).toContain("当前 66 个");
});
