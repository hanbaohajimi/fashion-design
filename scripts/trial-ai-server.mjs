import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";
const require = createRequire(new URL("../apps/worker/package.json", import.meta.url));
const sharp = require("sharp");
if (process.env.TRIAL_E2E !== "1" || process.env.AMUX_API_KEY !== "trial-local-only") throw new Error("AI 替身仅供隔离验收");
// Fixed local garment references keep pixel checks repeatable and expose crop,
// garment identity and cover-layout regressions that a solid rectangle hides.
const [heroImage, lookImage] = await Promise.all(["prototype-assets/impeccable/coat-original.png", "lookbook/look-02.webp"].map(async file =>
  (await sharp(resolve(import.meta.dirname, "../apps/web/public", file)).resize(768, 1024, { fit: "contain", background: "#ffffff" })
    .flatten({ background: "#ffffff" }).png().toBuffer()).toString("base64")));
function sample(schema, root = schema) {
  if (schema.$ref) return sample(schema.$ref.split("/").slice(1).reduce((value, key) => value[key], root), root);
  if ("const" in schema) return schema.const;
  if (schema.enum) return schema.enum[0];
  if (schema.anyOf || schema.oneOf) return sample((schema.anyOf ?? schema.oneOf).find((value) => value.type === "null") ?? (schema.anyOf ?? schema.oneOf)[0], root);
  if (schema.type === "null") return null;
  if (schema.type === "object" || schema.properties) return Object.fromEntries((schema.required ?? Object.keys(schema.properties ?? {})).map((key) => [key, sample(schema.properties[key], root)]));
  if (schema.type === "array") return Array.from({ length: schema.minItems ?? 0 }, () => sample(schema.items, root));
  if (schema.type === "number" || schema.type === "integer") return schema.minimum ?? 1;
  if (schema.type === "boolean") return false;
  return "试用设计样本".repeat(Math.ceil((schema.minLength ?? 1) / 6)).slice(0, schema.maxLength ?? 100);
}
let heifReference;
const lifecycleCalls = { deleted: 0, legacy: 0, archived: 0 };
const server = createServer(async (request, response) => {
  const send = (status, body) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };
  if (request.url === "/health") return send(200, { ok: true });
  if (request.url === "/trial/generation-lifecycle" && process.env.TRIAL_VERIFY_GENERATION_LIFECYCLE === "1") {
    return send(200, lifecycleCalls);
  }
  if (request.url === "/trial/heif-reference" && process.env.TRIAL_VERIFY_HEIF_WORKFLOW === "1") {
    return send(heifReference ? 200 : 404, heifReference ?? {});
  }
  try {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    if (request.url?.includes("/images/")) {
      const wire = Buffer.concat(chunks);
      if (process.env.TRIAL_VERIFY_GENERATION_LIFECYCLE === "1") {
        const match = /TRIAL-GENERATION-LIFECYCLE-(deleted|legacy|archived)\b/u.exec(wire.toString("utf8"));
        if (match) lifecycleCalls[match[1]]++;
      }
      const variation = wire.includes(Buffer.from("扩展一套新的完整服装"));
      if (process.env.TRIAL_VERIFY_HEIF_WORKFLOW === "1" && wire.includes(Buffer.from("HEIF-REFERENCE-CHECK"))) {
        const type = request.headers["content-type"] ?? "";
        let image;
        if (type.startsWith("multipart/form-data")) {
          const form = await new Response(wire, { headers: { "Content-Type": type } }).formData();
          const reference = form.get("image");
          if (reference && typeof reference !== "string") image = Buffer.from(await reference.arrayBuffer());
        } else {
          const input = JSON.parse(wire.toString("utf8")).image;
          const first = Array.isArray(input) ? input[0] : input;
          const encoded = typeof first === "string" && /^data:image\/(?:png|webp|jpeg);base64,(.+)$/u.exec(first);
          if (encoded) image = Buffer.from(encoded[1], "base64");
        }
        if (!image) return send(400, { error: { message: "缺少已转换的图像输入" } });
        const { data, info } = await sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        const rgba = (x, y) => [...data.subarray((info.width * y + x) * 4, (info.width * y + x) * 4 + 4)];
        heifReference = { format: (await sharp(image).metadata()).format, width: info.width, height: info.height,
          topLeft: rgba(Math.floor(info.width / 4), Math.floor(info.height / 4)),
          bottomRight: rgba(Math.floor(info.width * 3 / 4), Math.floor(info.height * 3 / 4)) };
      }
      return send(200, { created: Math.floor(Date.now() / 1000), data: [{ b64_json: variation ? lookImage : heroImage }] });
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const tool = body.tools?.[0];
    let result = sample(tool.input_schema);
    if (tool.name === "generated_image_moderation") result = { status: "approved", categories: [] };
    if (tool.name === "fashion_design_brief") result = { summary: "藏蓝通勤外套", garmentType: "外套", constraints: [], unknowns: ["材质和尺寸需规格验证"] };
    if (tool.name === "fashion_workflow_collaboration") result = { kind: "reply", message: "已读取当前画布，结果需设计师确认。", plan: null, objectiveUpdate: null, preferences: [] };
    send(200, { id: "trial-message", type: "message", role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "trial-call", name: tool.name, input: result }] });
  } catch { send(500, { error: { message: "Trial provider schema unsupported" } }); }
});
server.listen(4302, "127.0.0.1");
