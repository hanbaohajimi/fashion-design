import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { finishImageEdit, imageEditTemporaryKeys, prepareImageEdit, prepareInpaintInputs } from "./image-edit";
import { aiGenerationRequestSchema, imageGenerationPrompt, resolveGenerationImageInputs, type AiGenerationRequest } from "@fashion/ai";
import { readHeicPanel } from "../../tests/fixtures/heic-panel";
const request: AiGenerationRequest = {
  taskType: "i2i",
  prompt: "去背景",
  referenceImageUrl: "https://example.com/image.png",
  width: 1024,
  height: 1024,
  imageEdit: { intent: "remove_background" },
};
describe("图片编辑结果", () => {
  it("标注橡皮只清除扫过的像素并把结果交给模型", async () => {
    const source = await sharp({ create: { width: 160, height: 80, channels: 3, background: "white" } }).png().toBuffer();
    const edit: AiGenerationRequest = {
      ...request, prompt: "参考标记调整缝线",
      imageEdit: { intent: "markup", annotations: [{
        id: "seam", kind: "pen", color: "#dc2828", text: "", width: 20,
        points: [{ x: .125, y: .5 }, { x: .875, y: .5 }],
        erasures: [{ width: 16, points: [{ x: .375, y: -.2 }, { x: .375, y: -.125 }] }],
      }] },
    };
    const put = vi.fn<(key: string, bytes: Buffer, mime: string) => Promise<void>>(async () => {});
    await prepareImageEdit(edit, source, "paint", { put, get: async () => source, delete: async () => {}, downloadUrl: async key => `https://example.test/${key}` });
    const marked = put.mock.calls[0]?.[1];
    if (!marked) throw new Error("缺少提交给模型的标记图");
    const pixel = async (x: number, y: number) =>
      [...await sharp(marked).extract({ left: x, top: y, width: 1, height: 1 }).removeAlpha().raw().toBuffer()];
    expect(await pixel(80, 33)).toEqual([255, 255, 255]);
    expect(await pixel(80, 44)).toEqual([220, 40, 40]);
    expect(await pixel(68, 33)).toEqual([220, 40, 40]);
  });
  it("画幅任务按正立方向验收比例，规范同画幅输出尺寸，拒绝错误构图", async () => {
    const edit: AiGenerationRequest = { ...request, width: 1024, height: 768, imageEdit: { intent: "reframe" } };
    const rotated = await sharp({ create: { width: 600, height: 800, channels: 3, background: "#53644b" } })
      .withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const result = await finishImageEdit(rotated, edit);
    expect(await sharp(result).metadata()).toMatchObject({ width: 1024, height: 768, format: "png" });
    const square = await sharp({ create: { width: 768, height: 768, channels: 3, background: "white" } }).png().toBuffer();
    await expect(finishImageEdit(square, edit)).rejects.toMatchObject({ code: "IMAGE_EDIT_INVALID_RESULT" });
    expect(aiGenerationRequestSchema.safeParse(edit).success).toBe(true);
    expect(aiGenerationRequestSchema.safeParse({ ...edit, referenceImageUrl: undefined, taskType: "t2i" }).success).toBe(false);
    expect(imageEditTemporaryKeys("reframe", edit)).toEqual([]);
  });
  it("局部线标以第二张同尺寸参考图提交，原图和用户指令各自保留", async () => {
    const edit: AiGenerationRequest = {
      ...request, taskType: "i2i", referencePolicy: "instruction", prompt: "沿线收窄袖子",
      referenceImageUrl: "https://example.test/original.png", referenceImages: [{ order: 0, url: "https://example.test/original.png" }],
      imageEdit: { intent: "markup", annotations: [{ id: "cuff", kind: "ellipse", points: [{ x: .25, y: .25 }, { x: .75, y: .75 }], color: "#ff0000", text: "", width: 4 }] },
    };
    const source = await sharp({ create: { width: 160, height: 80, channels: 4, background: "white" } }).png().toBuffer();
    const put = vi.fn<(key: string, bytes: Buffer, contentType: string) => Promise<void>>(async () => {});
    const prepared = await prepareImageEdit(edit, source, "mark", { put, get: async () => source, delete: async () => {}, downloadUrl: async key => `https://example.test/${key}` });
    expect(aiGenerationRequestSchema.safeParse(prepared).success).toBe(true);
    expect(resolveGenerationImageInputs(prepared).urls).toEqual([edit.referenceImageUrl, "https://example.test/image-edit/mark/annotations.png"]);
    expect(imageGenerationPrompt(prepared)).toContain("Image 2");
    expect(prepared.prompt).toBe(edit.prompt);
    expect(imageEditTemporaryKeys("mark", edit)).toEqual(["image-edit/mark/annotations.png"]);
    const marked = put.mock.calls[0]?.[1];
    if (!marked) throw new Error("缺少标记参考图");
    expect(await sharp(marked).metadata()).toMatchObject({ width: 160, height: 80 });
    const pixel = (bytes: Buffer, x: number, y: number) => sharp(bytes).extract({ left: x, top: y, width: 1, height: 1 }).ensureAlpha().raw().toBuffer();
    expect([...await pixel(marked, 80, 20)]).toEqual([255, 0, 0, 255]);
    expect(await pixel(marked, 80, 40)).toEqual(await pixel(source, 80, 40));
    expect([...await pixel(source, 80, 20)]).toEqual([255, 255, 255, 255]);
    expect(aiGenerationRequestSchema.safeParse({ ...edit, imageEdit: { intent: "markup", annotations: [] } }).success).toBe(false);
  });
  it("HEIC 局部编辑和扩图沿用正立原图、按用户坐标保留原像素", async () => {
    const source = await readHeicPanel();
    const mask = await sharp({ create: { width: 160, height: 320, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const normalized = await prepareInpaintInputs(source, mask);
    const original = await sharp(normalized.source).raw().toBuffer({ resolveWithObject: true });
    expect(original.info).toMatchObject({ width: 160, height: 320, channels: 4 });
    const green = (240 * 160 + 120) * 4;
    expect(original.data[green + 1]).toBeGreaterThan(150);
    expect(original.data[green + 3]).toBe(128);

    const edit = { ...request, imageEdit: { intent: "outpaint" as const, outpaint: { width: 800, height: 832, left: 32, top: 32 } } };
    const put = vi.fn();
    const prepared = await prepareImageEdit(edit, source, "heic-outpaint", { put, get: async () => source, delete: async () => {}, downloadUrl: async key => `https://private.test/${key}` });
    expect(prepared).toMatchObject({ taskType: "inpaint", width: 800, height: 832 });
    const generated = await sharp({ create: { width: 800, height: 832, channels: 4, background: "white" } }).png().toBuffer();
    const expanded = await finishImageEdit(generated, edit, source);
    const retained = await sharp(expanded).extract({ left: 32, top: 32, width: 160, height: 320 }).raw().toBuffer();
    expect(retained.equals(original.data)).toBe(true);
  });
  it.each(["empty", "structured", "legacy"] as const)("扩图准备后的%s参考仍是可实际提交的请求，并以扩展原图绑定蒙版", async (kind) => {
    const source = await sharp({ create: { width: 256, height: 256, channels: 4, background: "red" } }).png().toBuffer();
    const storage = { get: async () => source, delete: async () => {}, put: vi.fn(async () => {}), downloadUrl: async (key: string) => `https://private.test/${key}` };
    const detail = "https://private.test/detail.png";
    const input: AiGenerationRequest = { ...request, imageEdit: { intent: "outpaint", outpaint: { width: 1024, height: 1024, left: 128, top: 256 } },
      ...(kind === "legacy" ? { referenceImageUrls: [request.referenceImageUrl, detail] } : { referenceImages: kind === "empty" ? [] : [{ order: 0, url: detail, role: "detail_ref", weight: 0.5 }] }),
    };
    const prepared = await prepareImageEdit(input, source, "outpaint-references", storage);
    expect(aiGenerationRequestSchema.safeParse(prepared).success).toBe(true);
    expect(prepared.referenceImageUrl).toBe("https://private.test/image-edit/outpaint-references/input.png");
    if (kind === "legacy") expect(prepared.referenceImageUrls).toEqual([prepared.referenceImageUrl, detail]);
    if (kind === "structured") expect(prepared).toMatchObject({ referenceImages: [{ order: 0, url: detail, role: "detail_ref", weight: 0.5 }] });
  });
  it("标记参考图不会挤掉用户的额外图片及用途，超限在写入前拒绝", async () => {
    const source = await sharp({ create: { width: 32, height: 32, channels: 4, background: "white" } }).png().toBuffer();
    const put = vi.fn(async () => {});
    const storage = { put, get: async () => source, delete: async () => {}, downloadUrl: async (key: string) => `https://example.test/${key}` };
    const reference = { order: 8, url: "https://example.test/fabric.png", role: "fabric_texture" as const, weight: .6 };
    const edit: AiGenerationRequest = { ...request, imageEdit: { intent: "feedback" }, referenceImages: [reference] };
    const prepared = await prepareImageEdit(edit, source, "references", storage);
    expect(prepared).toMatchObject({ referenceImageUrls: [request.referenceImageUrl, "https://example.test/image-edit/references/annotations.png", reference.url], referenceImages: [expect.objectContaining({ order: 0, url: request.referenceImageUrl }), expect.objectContaining({ order: 1 }), { ...reference, order: 2 }] });
    put.mockClear();
    await expect(prepareImageEdit({ ...edit, referenceImages: Array.from({ length: 15 }, (_, order) => ({ ...reference, order })) }, source, "too-many", storage)).rejects.toThrow("最多附加 14 张");
    expect(put).not.toHaveBeenCalled();
  });
  it("意见参考图包含可见编号，未标记区域与原图输入保持不变", async () => {
    const source = await sharp({ create: { width: 200, height: 200, channels: 4, background: "#e0d8c0" } }).png().toBuffer();
    const original = Buffer.from(source);
    const put = vi.fn<(key: string, bytes: Buffer, contentType: string) => Promise<void>>(async () => {});
    const beforeWrite = vi.fn(async () => {});
    const prepared = await prepareImageEdit({ ...request, imageEdit: { intent: "feedback", markers: [{ number: 8, point: { x: .5, y: .5 } }] } }, source, "marker-test", { put, get: async () => source, delete: async () => {}, downloadUrl: async key => `https://example.test/${key}` }, beforeWrite);
    expect(prepared).toMatchObject({ referenceImageUrls: [request.referenceImageUrl, "https://example.test/image-edit/marker-test/annotations.png"] });
    expect(beforeWrite).toHaveBeenCalledOnce();
    expect(put).toHaveBeenCalledOnce();
    const annotated = put.mock.calls[0]?.[1];
    if (!annotated) throw new Error("未生成标记参考图");
    const crop = { left: 88, top: 88, width: 24, height: 24 };
    expect(await sharp(annotated).extract(crop).raw().toBuffer()).not.toEqual(await sharp(source).extract(crop).raw().toBuffer());
    const untouched = { left: 0, top: 0, width: 50, height: 50 };
    expect(await sharp(annotated).extract(untouched).raw().toBuffer()).toEqual(await sharp(source).extract(untouched).raw().toBuffer());
    expect(source).toEqual(original);
  });
  it("局部重绘逐像素保护选区外RGBA，羽化区域按透明度混合", async () => {
    const original = Buffer.from([90, 150, 210, 0, 90, 150, 210, 64, 90, 150, 210, 128, 90, 150, 210, 255]);
    const source = await sharp(original, { raw: { width: 4, height: 1, channels: 4 } }).png().toBuffer();
    const mask = await sharp(Buffer.from([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 128, 0, 0, 0, 0]), { raw: { width: 4, height: 1, channels: 4 } }).png().toBuffer();
    const generated = await sharp({ create: { width: 4, height: 1, channels: 4, background: "blue" } }).png().toBuffer();
    const edit: AiGenerationRequest = { taskType: "inpaint", prompt: "只改袖口", referenceImageUrl: "https://example.com/source.png", maskImageUrl: "https://example.com/mask.png", width: 1024, height: 1024 };
    const result = await finishImageEdit(generated, edit, source, mask);
    const pixels = await sharp(result).raw().toBuffer();
    expect(pixels.subarray(0, 8)).toEqual(original.subarray(0, 8));
    expect([...pixels.subarray(8)]).toEqual([30, 50, 240, 191, 0, 0, 255, 255]);
    expect(await sharp(result).metadata()).toMatchObject({ format: "png", width: 4, height: 1 });
    await expect(finishImageEdit(generated, edit, source)).rejects.toThrow("缺少原图或蒙版");
  });

  it.each(["edit", "erase"] as const)("硬边蒙版在选区内平滑过渡并保留中心结果：%s", async (intent) => {
    const width = 256;
    const height = 256;
    const region = { left: 64, top: 64, width: 128, height: 128 };
    const source = await sharp({ create: { width, height, channels: 4, background: "white" } }).png().toBuffer();
    const generated = await sharp({ create: { width, height, channels: 4, background: "blue" } }).png().toBuffer();
    const mask = await sharp({ create: { width, height, channels: 4, background: "black" } }).composite([{
      input: { create: { width: region.width, height: region.height, channels: 4, background: "black" } },
      left: region.left, top: region.top, blend: "dest-out",
    }]).png().toBuffer();
    const edit: AiGenerationRequest = {
      taskType: "inpaint", prompt: "局部编辑", referenceImageUrl: request.referenceImageUrl,
      maskImageUrl: "https://example.com/mask.png", width, height, imageEdit: { intent },
    };
    const result = await finishImageEdit(generated, edit, source, mask);
    const pixels = await sharp(result).raw().toBuffer();
    const red = (x: number) => pixels.readUInt8((128 * width + x) * 4);
    expect(red(63)).toBe(255);
    expect(red(64)).toBeGreaterThan(175);
    expect(red(64)).toBeGreaterThan(red(67));
    expect(red(128)).toBe(0);
    expect(await sharp(result).extract({ left: 0, top: 0, width: 64, height }).raw().toBuffer())
      .toEqual(await sharp(source).extract({ left: 0, top: 0, width: 64, height }).raw().toBuffer());
  });

  it("原图按EXIF正向对齐蒙版，小尺寸供应商结果只回填选区", async () => {
    const source = await sharp({ create: { width: 20, height: 10, channels: 3, background: "red" } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const mask = await sharp({ create: { width: 10, height: 20, channels: 4, background: "black" } })
      .composite([{ input: { create: { width: 5, height: 20, channels: 4, background: "black" } }, left: 5, top: 0, blend: "dest-out" }]).png().toBuffer();
    const blue = await sharp({ create: { width: 2, height: 4, channels: 4, background: "blue" } }).png().toBuffer();
    const edit: AiGenerationRequest = { taskType: "inpaint", prompt: "修改右半边", referenceImageUrl: "https://example.com/source.png", maskImageUrl: "https://example.com/mask.png", width: 512, height: 1024 };
    const result = await finishImageEdit(blue, edit, source, mask);
    expect(await sharp(result).metadata()).toMatchObject({ width: 10, height: 20 });
    expect((await sharp(result).metadata()).orientation).toBeUndefined();
    expect(await sharp(result).extract({ left: 0, top: 0, width: 5, height: 20 }).ensureAlpha().raw().toBuffer())
      .toEqual(await sharp(source).rotate().extract({ left: 0, top: 0, width: 5, height: 20 }).ensureAlpha().raw().toBuffer());
    expect([...await sharp(result).extract({ left: 9, top: 19, width: 1, height: 1 }).raw().toBuffer()]).toEqual([0, 0, 255, 255]);
  });

  it.each(["no-alpha", "unselected", "wrong-size", "corrupt"])("在生成前拒绝无效蒙版：%s", async kind => {
    const source = await sharp({ create: { width: 16, height: 16, channels: 4, background: "red" } }).png().toBuffer();
    const mask = kind === "corrupt" ? Buffer.from("broken") : await sharp({ create: { width: kind === "wrong-size" ? 8 : 16, height: 16, channels: kind === "no-alpha" ? 3 : 4, background: { r: 0, g: 0, b: 0, alpha: kind === "unselected" || kind === "no-alpha" ? 1 : 0 } } }).png().toBuffer();
    await expect(prepareInpaintInputs(source, mask)).rejects.toMatchObject({ code: "IMAGE_EDIT_INVALID_INPUT" });
  });
  it("扩图后原图区域的透明、半透明和不透明像素都原样保留", async () => {
    const pixels = Buffer.from([
      230, 80, 30, 255, 10, 140, 210, 128, 50, 100, 150, 0, 90, 180, 40, 64,
    ]);
    const source = await sharp(pixels, {
      raw: { width: 2, height: 2, channels: 4 },
    })
      .png()
      .toBuffer();
    const generated = await sharp({
      create: { width: 1024, height: 1024, channels: 4, background: "blue" },
    })
      .png()
      .toBuffer();
    const edit: AiGenerationRequest = {
      ...request,
      imageEdit: {
        intent: "outpaint",
        outpaint: { width: 1024, height: 1024, left: 32, top: 48 },
      },
    };
    const result = await finishImageEdit(generated, edit, source);
    const originalRegion = await sharp(result)
      .extract({ left: 32, top: 48, width: 2, height: 2 })
      .ensureAlpha()
      .raw()
      .toBuffer();
    expect(originalRegion).toEqual(pixels);
    const expandedPixel = await sharp(result)
      .extract({ left: 0, top: 0, width: 1, height: 1 })
      .ensureAlpha()
      .raw()
      .toBuffer();
    expect([...expandedPixel]).toEqual([0, 0, 255, 255]);
  });

  it("扩图接缝仅在外圈过渡，透明边缘不扩散原图颜色", async () => {
    const width = 256;
    const height = 256;
    const frame = { width: 1024, height: 1024, left: 256, top: 256 };
    const source = await sharp({ create: { width, height, channels: 4, background: "red" } }).composite([{
      input: { create: { width: 32, height: 32, channels: 4, background: "black" } },
      left: 100, top: 0, blend: "dest-out",
    }]).png().toBuffer();
    const generated = await sharp({
      create: { width: frame.width, height: frame.height, channels: 4, background: "blue" },
    }).png().toBuffer();
    const result = await finishImageEdit(generated, { ...request, imageEdit: { intent: "outpaint", outpaint: frame } }, source);
    const pixels = await sharp(result).raw().toBuffer();
    const pixel = (x: number, y: number) => [...pixels.subarray((y * frame.width + x) * 4, (y * frame.width + x) * 4 + 4)];
    expect(pixel(300, 255)).toEqual([255, 0, 0, 255]);
    expect(pixel(300, 252)[0]).toBeGreaterThan(0);
    expect(pixel(300, 200)).toEqual([0, 0, 255, 255]);
    expect(pixel(366, 255)).toEqual([0, 0, 255, 255]);
    expect(await sharp(result).extract({ left: frame.left, top: frame.top, width, height }).raw().toBuffer())
      .toEqual(await sharp(source).raw().toBuffer());
  });
  it("扩图缺失原图或范围无效时拒绝产出，不把未保护结果当成成功", async () => {
    const source = await sharp({
      create: { width: 16, height: 16, channels: 4, background: "red" },
    })
      .png()
      .toBuffer();
    const edit: AiGenerationRequest = {
      ...request,
      imageEdit: {
        intent: "outpaint",
        outpaint: { width: 1024, height: 1024, left: 1020, top: 0 },
      },
    };
    await expect(finishImageEdit(source, edit, source)).rejects.toThrow(
      "完整包含原图",
    );
    await expect(finishImageEdit(source, edit)).rejects.toThrow("缺少原图");
  });

  it("扩图模型照搬原图和透明留白时不会保存为空扩展", async () => {
    const frame = { width: 1024, height: 1024, left: 128, top: 128 };
    const source = await sharp({ create: { width: 256, height: 256, channels: 4, background: "red" } }).png().toBuffer();
    const unchanged = await sharp({
      create: { width: frame.width, height: frame.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    }).composite([{ input: source, left: frame.left, top: frame.top }]).png().toBuffer();
    await expect(finishImageEdit(unchanged, {
      ...request, imageEdit: { intent: "outpaint", outpaint: frame },
    }, source)).rejects.toMatchObject({ code: "IMAGE_EDIT_INVALID_RESULT" });
  });
  it("扩图按EXIF正向尺寸保护原图并去除旋转元数据", async () => {
    const source = await sharp({
      create: { width: 20, height: 10, channels: 3, background: "red" },
    })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const original = await sharp(source)
      .rotate()
      .ensureAlpha()
      .raw()
      .toBuffer();
    const generated = await sharp({
      create: { width: 1024, height: 1024, channels: 3, background: "blue" },
    })
      .jpeg()
      .toBuffer();
    const edit: AiGenerationRequest = {
      ...request,
      imageEdit: {
        intent: "outpaint",
        outpaint: { width: 1024, height: 1024, left: 7, top: 9 },
      },
    };
    const result = await finishImageEdit(generated, edit, source);
    expect(await sharp(result).metadata()).toMatchObject({
      width: 1024,
      height: 1024,
      format: "png",
    });
    expect((await sharp(result).metadata()).orientation).toBeUndefined();
    expect(
      await sharp(result)
        .extract({ left: 7, top: 9, width: 10, height: 20 })
        .ensureAlpha()
        .raw()
        .toBuffer(),
    ).toEqual(original);
  });
  it("拒绝白底和全透明图片，只接受包含主体的透明图片", async () => {
    const white = await sharp({
      create: { width: 16, height: 16, channels: 4, background: "white" },
    })
      .png()
      .toBuffer();
    const transparent = await sharp({
      create: {
        width: 16,
        height: 16,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .png()
      .toBuffer();
    await expect(finishImageEdit(white, request)).rejects.toThrow("透明区域");
    await expect(finishImageEdit(transparent, request)).rejects.toThrow("主体");
    const valid = await sharp(transparent)
      .composite(
        [{ input: white, left: 8, top: 0 }].map((v) => ({
          ...v,
          input: {
            create: {
              width: 8,
              height: 16,
              channels: 4 as const,
              background: "red",
            },
          },
        })),
      )
      .png()
      .toBuffer();
    await expect(finishImageEdit(valid, request)).resolves.toEqual(valid);
  });
  it("扩图蒙版保护原图，最终重新合成原始像素", async () => {
    const source = await sharp({
      create: { width: 16, height: 16, channels: 4, background: "red" },
    })
      .png()
      .toBuffer();
    const stored = new Map<string, Buffer>();
    const frame = { width: 1024, height: 1024, left: 32, top: 48 };
    const edit = {
      ...request,
      imageEdit: { intent: "outpaint" as const, outpaint: frame },
    };
    const prepared = await prepareImageEdit(edit, source, "task", {
      get: async (key) => stored.get(key) ?? Buffer.alloc(0),
      put: async (key, bytes) => {
        stored.set(key, bytes);
      },
      delete: async () => {},
      downloadUrl: async (key) => `https://example.com/${key}`,
    });
    expect(prepared.taskType).toBe("inpaint");
    const expanded = stored.get("image-edit/task/input.png");
    if (!expanded) throw new Error("扩图输入图未生成");
    const margin = await sharp(expanded).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
    expect(margin[3]).toBe(0);
    const mask = stored.get("image-edit/task/mask.png");
    expect(mask).toBeDefined();
    const sample = await sharp(mask)
      .extract({ left: 32, top: 48, width: 1, height: 1 })
      .raw()
      .toBuffer();
    expect(sample[3]).toBe(255);
    const generated = await sharp({
      create: { width: 1024, height: 1024, channels: 4, background: "blue" },
    })
      .png()
      .toBuffer();
    const result = await finishImageEdit(generated, edit, source);
    const pixel = await sharp(result)
      .extract({ left: 32, top: 48, width: 1, height: 1 })
      .raw()
      .toBuffer();
    expect([...pixel].slice(0, 3)).toEqual([255, 0, 0]);
    await expect(
      prepareImageEdit(
        {
          ...edit,
          imageEdit: { intent: "outpaint", outpaint: { ...frame, left: 1020 } },
        },
        source,
        "task",
        {
          get: async () => source,
          put: async () => {},
          delete: async () => {},
          downloadUrl: async () => "https://example.com",
        },
      ),
    ).rejects.toThrow("完整包含原图");
  });
});
