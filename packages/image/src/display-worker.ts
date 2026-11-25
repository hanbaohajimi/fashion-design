import { parentPort, workerData } from "node:worker_threads";
import { openUprightImage } from "./index";

const port = parentPort;
if (!port || !(workerData instanceof Uint8Array)) throw new Error("缺少预览图片");

async function render(input: Uint8Array) {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const { image } = await openUprightImage(bytes);
  const png = await image.png().toBuffer();
  // A native Sharp Buffer can have a non-transferable backing store even when its offset is zero.
  return Uint8Array.from(png);
}

void render(workerData).then(
  body => port.postMessage(body, [body.buffer]),
  (error: unknown) => port.postMessage({ error: error instanceof Error ? error.message : "无法生成 HEIF 原图预览" }),
);
