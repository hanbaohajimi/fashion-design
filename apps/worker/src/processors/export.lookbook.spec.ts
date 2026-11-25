import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import PDFDocument from "pdfkit";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import { renderLookbook } from "./export.processor";
import { readHeicPanel } from "../../tests/fixtures/heic-panel";

const title = "城市漫游 · 从清晨通勤到傍晚街角的轻户外层搭系列与城市日常服装廓形研究";
const project = "春夏城市服装设计联合开发项目 · 面向日常通勤、周末步行与轻量出行的服装材质、廓形比例与多层搭配研究，以及从街头造型到样衣评审的整组设计提案";
const colors = ([
  ["#ECE7DC", "原棉白"], ["#A8BAC7", "日晒后的蓝白条纹衬衫经纬综合色"], ["#8D664B", "细条灯芯绒棕"],
  ["#797C59", "橄榄叶绿"], ["#B7A8BC", "雾紫"], ["#262B2C", "炭黑"],
  ["#D9B640", "冲锋衣亮黄"], ["#5C5F60", "石墨灰"], ["#293847", "暮色藏蓝"],
  ["#9D998E", "羊毛暖灰"], ["#B78B62", "沙丘驼"], ["#AAB3A0", "亚麻鼠尾草绿"],
] as const).map(([hex, name]): { hex: string; name: string } => ({ hex, name }));
const labels = [
  "宽松蓝白条纹衬衫搭配罗纹背心、浅色牛仔与编织腰带的通勤分层组合",
  "细条灯芯绒夹克与打褶短裤", "淡紫抓绒上衣与尼龙短裤", "轻量冲锋衣与束脚运动裤",
  "藏蓝高领针织衫与羊毛长裤", "灯芯绒西装与沙漠短靴", "水洗黑连帽衫与工装长裤", "亚麻开领衬衫与百慕大短裤",
];
const review = process.env.LOOKBOOK_DELIVERY_REVIEW === "1";
const root = resolve(__dirname, "../../../..");

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

async function book(palette: typeof colors, garments = labels, name = title, projectName = project, id = "review") {
  const fixture = await sharp({ create: { width: 80, height: 140, channels: 3, background: "#899889" } }).png().toBuffer();
  const looks = garments.map((garmentTypeLabel, index) => ({
    ordinal: index + 1, garmentTypeLabel, designAsset: { url: `look-${String(index + 1).padStart(2, "0")}.webp` },
  }));
  return renderLookbook({ id, createdAt: new Date("2026-11-24T02:30:00Z"), collection: { dna: { palette }, looks, name } },
    file => review ? readFile(resolve(root, "apps/web/public/lookbook", file)) : Promise.resolve(fixture), { projectName });
}

async function keepSample(file: string, body: Buffer) {
  if (!review) return;
  const directory = resolve(root, "output/delivery-review");
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, file), body);
}

it("完整排入十二个色名和色值，八款服装分为两张四款内页", async () => {
  const text = vi.spyOn(PDFDocument.prototype, "text");
  const { body } = await book(colors);
  const drawn = text.mock.calls.map(call => call[0]);
  for (const { hex, name } of colors) {
    expect(drawn).toContain(hex);
    expect(drawn).toContain(name);
  }
  expect(drawn).toContain(project);
  for (const label of labels) expect(drawn).toContain(label);
  expect(body.toString("latin1").match(/\/Type\s*\/Page\b/gu)).toHaveLength(3);
  await keepSample("city-walk-lookbook.pdf", body);
});

it("空色板只显示真实空态，不绘制色号", async () => {
  const text = vi.spyOn(PDFDocument.prototype, "text");
  const { body } = await book([], labels.slice(0, 2));
  const drawn = text.mock.calls.map(call => String(call[0]));
  expect(drawn).toContain("尚未填写色板");
  expect(drawn.some(line => /^#[\da-f]{6}$/iu.test(line))).toBe(false);
  expect(body.toString("latin1").match(/\/Type\s*\/Page\b/gu)).toHaveLength(2);
  await keepSample("empty-palette-lookbook.pdf", body);
});

it("私有 HEIC 的封面和款式页均嵌入正确方向的 JPEG", async () => {
  const placed = vi.spyOn(PDFDocument.prototype, "image");
  const { body } = await renderLookbook({
    id: "heic-series", createdAt: new Date(0),
    collection: { name: "Coat Series", dna: { palette: [{ name: "Blue", hex: "#243950" }] }, looks: [
      { ordinal: 1, garmentTypeLabel: "Coat", designAsset: { url: "s3://originals/fixture/source" } },
    ] },
  }, readHeicPanel);
  expect(body.subarray(0, 5).toString()).toBe("%PDF-");
  expect(placed).toHaveBeenCalledTimes(2);
  for (const [photo] of placed.mock.calls) {
    if (!Buffer.isBuffer(photo)) throw new Error("样册缺少嵌图");
    expect(await sharp(photo).metadata()).toMatchObject({ format: "jpeg", width: 160, height: 320 });
    const green = await sharp(photo).extract({ left: 120, top: 240, width: 1, height: 1 }).raw().toBuffer();
    // Expected compositing of alpha-128 green on the lookbook's warm paper.
    expect(green.readUInt8(0)).toBeCloseTo(137, -1);
    expect(green.readUInt8(1)).toBeCloseTo(206, -1);
  }
});

it.each([1, 2, 3, 4, 7])("各页按该页实际款数分配全宽，保留款号与品类：%i 款", async total => {
  const image = vi.spyOn(PDFDocument.prototype, "image");
  const text = vi.spyOn(PDFDocument.prototype, "text");
  const { body } = await book([], labels.slice(0, total));
  const pictures = image.mock.calls.slice(1); // The first draw is the cover photograph.
  expect(pictures).toHaveLength(total);
  expect(body.toString("latin1").match(/\/Type\s*\/Page\b/gu)).toHaveLength(1 + Math.ceil(total / 4));
  for (let first = 0; first < total; first += 4) {
    const spread = pictures.slice(first, first + 4);
    const width = (841.89 - 2 * 42 - 14 * (spread.length - 1)) / spread.length;
    spread.forEach((call, i) => {
      const [x, y, options] = call.slice(1) as [number, number, { fit: [number, number]; align: string; valign: string }];
      expect(x).toBeCloseTo(42 + i * (width + 14), 2);
      expect(options.fit[0]).toBeCloseTo(width, 2);
      expect(options.fit[1]).toBeGreaterThan(0);
      expect(y + options.fit[1] + 25).toBeLessThan(595.28 - 43);
      expect(options).toMatchObject({ align: "center", valign: "center" });
      expect(text.mock.calls.some(([value]) => value === `LOOK ${String(first + i + 1).padStart(2, "0")}`)).toBe(true);
      expect(text.mock.calls.some(([value]) => value === labels[first + i])).toBe(true);
    });
  }
});

it.each([[640, 40], [40, 640]])("单张极端比例原图按实际比例居中，四边落在款式页可印区域：%i × %i", async (width, height) => {
  const photograph = await sharp({ create: { width, height, channels: 3, background: "#647875" } }).png().toBuffer();
  const transform = vi.spyOn(PDFDocument.prototype, "transform");
  await renderLookbook({
    id: "solo", createdAt: new Date("2026-11-24T00:00:00Z"),
    collection: { name: "样衣细节", dna: null, looks: [{ garmentTypeLabel: "廓形", ordinal: 1, designAsset: { url: "detail" } }] },
  }, async () => photograph);
  // PDFKit places the actual decoded image through this PDF coordinate transform.
  const pictures = transform.mock.calls.filter(([w, skewX, skewY, h]) => Number(w) > 1 && Number(h) < -1 && skewX === 0 && skewY === 0);
  expect(pictures).toHaveLength(2);
  const placement = pictures.at(-1);
  if (!placement) throw new Error("缺少款式页图片");
  const [w, , , flippedHeight, x, bottom] = placement.map(Number);
  if (w === undefined || flippedHeight === undefined || x === undefined || bottom === undefined) throw new Error("缺少图片变换尺寸");
  const h = -flippedHeight;
  expect(w / h).toBeCloseTo(width / height, 4);
  expect(x + w / 2).toBeCloseTo(841.89 / 2, 2);
  expect(x).toBeGreaterThanOrEqual(41.99);
  expect(x + w).toBeLessThanOrEqual(841.89 - 41.99);
  expect(bottom - h).toBeGreaterThan(59);
  expect(bottom + 25).toBeLessThan(595.28 - 43);
});

it("最长色名与服装类型仍完整进入对应列，八款保持三页", async () => {
  const text = vi.spyOn(PDFDocument.prototype, "text");
  const longColors = colors.map((color, i) => ({ ...color, name: "青".repeat(38) + String(i + 1).padStart(2, "0") }));
  const longLabels = labels.map((_, i) => "款".repeat(62) + String(i + 1).padStart(2, "0"));
  const { body } = await book(longColors, longLabels, "系列".repeat(40), "项目".repeat(40));
  const drawn = text.mock.calls.map(call => call[0]);
  for (const name of [...longColors.map(color => color.name), ...longLabels]) expect(drawn).toContain(name);
  expect(body.toString("latin1").match(/\/Type\s*\/Page\b/gu)).toHaveLength(3);
});

it.each([
  ["zh", "城市漫游".repeat(18) + "春夏外套限定版", "限定版"],
  ["latin", "W".repeat(72) + "TAILLOOK", "TAILLOOK"],
])("长系列名 %s 完整排入两页，文件名保留可识别的首尾与独立任务身份", async (tag, name, ending) => {
  const prototype: PDFKit.PDFDocument = PDFDocument.prototype;
  const drawText = prototype.text;
  const text = vi.spyOn(prototype, "text").mockImplementation(function (
    this: PDFKit.PDFDocument, value: string, x?: number | PDFKit.Mixins.TextOptions, y?: number, options?: PDFKit.Mixins.TextOptions,
  ) {
    if (value === name && y === 82) {
      // The cover should not leave the final one or two characters alone on a line.
      expect(this.heightOfString(name, options)).toBeCloseTo(this.heightOfString(name.slice(0, -2), options));
    }
    return typeof x === "number" ? drawText.bind(this)(value, x, y, options) : drawText.bind(this)(value, x);
  });
  const id = "cqa123456789012345678901";
  const first = await book(colors.slice(0, 1), labels.slice(0, 1), name, "上海成衣工作室", id);
  expect(text.mock.calls.filter(call => call[0] === name)).toHaveLength(2);
  expect(first.body.toString("latin1").match(/\/Type\s*\/Page\b/gu)).toHaveLength(2);
  expect(first.fileName.startsWith(name.slice(0, 4))).toBe(true);
  const suffix = `-lookbook-20261124T023000Z-${createHash("sha256").update(id).digest("hex").slice(0, 8)}.pdf`;
  expect(first.fileName.endsWith(ending + suffix)).toBe(true);
  expect(first.fileName).not.toContain(id);
  expect(Buffer.byteLength(first.fileName)).toBeLessThanOrEqual(255);
  expect(() => encodeURIComponent(first.fileName)).not.toThrow();
  const second = await book(colors.slice(0, 1), labels.slice(0, 1), name, "上海成衣工作室", "cqa123456789012345678902");
  expect(second.fileName).not.toBe(first.fileName);
  await keepSample(`long-series-${tag}.pdf`, first.body);
});

it("少色色板封面以独立作品区完整展示核心款，并给色名留出宽度", async () => {
  const image = vi.spyOn(PDFDocument.prototype, "image");
  const text = vi.spyOn(PDFDocument.prototype, "text");
  const { body } = await book(colors.slice(0, 3), labels.slice(0, 2));
  const first = image.mock.calls[0];
  const size = (first?.[3] as PDFKit.Mixins.ImageOption | undefined)?.fit;
  expect(size?.[0]).toBeGreaterThan(320);
  expect(size?.[1]).toBeGreaterThan(410);
  for (const color of colors.slice(0, 3)) {
    const swatch = text.mock.calls.find(call => call[0] === color.name);
    const options = swatch?.[3] as PDFKit.Mixins.TextOptions | undefined;
    expect(Number(swatch?.[1]) + Number(options?.width)).toBeLessThan(Number(first?.[1]));
  }
  expect(body.toString("latin1").match(/\/Type\s*\/Page\b/gu)).toHaveLength(2);
  await keepSample("short-palette-hero.pdf", body);
});

const latinFont = ["C:/Windows/Fonts/arial.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"].find(existsSync);
it.skipIf(!latinFont).each(["project", "color"])("字体检查覆盖 %s 中特有的汉字", async field => {
  vi.stubEnv("EXPORT_PDF_FONT_PATH", latinFont);
  await expect(book([{ hex: "#AABBCC", name: field === "color" ? "靛蓝" : "Indigo" }], ["Jacket"], "Collection",
    field === "project" ? "城市漫游" : "Project")).rejects.toMatchObject({ code: "EXPORT_FONT_UNAVAILABLE" });
});
