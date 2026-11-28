import sharp from "sharp";
import type { FittingSubjectRows } from "./fitting-subject-bounds";

type PredictMatte = (rgba: Buffer, width: number, height: number) => Promise<Buffer>;

function visibleCenter(
  alpha: Buffer, width: number, left: number, right: number, top: number, bottom: number, threshold: number,
) {
  let sum = 0;
  let count = 0;
  for (let y = top; y <= bottom; y += 2) {
    for (let x = left; x <= right; x++) {
      if (alpha.readUInt8(y * width + x) >= threshold) {
        sum += x;
        count++;
      }
    }
  }
  return count ? sum / count : undefined;
}

function crownTop(alpha: Buffer, width: number, top: number, left: number, right: number, subjectHeight: number) {
  const minimum = Math.max(3, width * 0.012);
  for (let y = Math.max(0, top - Math.round(subjectHeight * 0.075)); y < top; y++) {
    let visible = 0;
    for (let x = left; x <= right; x++) if (alpha.readUInt8(y * width + x) >= 50) visible++;
    if (visible >= minimum) return y;
  }
  return top;
}

function weakHead(alpha: Buffer, width: number, left: number, right: number, top: number, bottom: number) {
  let samples = 0;
  let weak = 0;
  for (let y = top; y <= bottom; y += 2) {
    for (let x = left; x <= right; x += 2) {
      samples++;
      if (alpha.readUInt8(y * width + x) < 226) weak++;
    }
  }
  return weak > samples * 0.07;
}

/** Give uncertain heads more pixels at inference time, keeping the original colours and soft outline. */
export async function restoreFittingHead(
  rgba: Buffer, alpha: Buffer, width: number, height: number, subject: FittingSubjectRows, predict: PredictMatte,
) {
  const subjectHeight = subject.bottom - subject.top + 1;
  if (subjectHeight < 80) return;
  const distance = (fraction: number) => Math.round(subjectHeight * fraction);
  const torso = visibleCenter(alpha, width, 0, width - 1, subject.top + distance(0.21), subject.top + distance(0.29), 200);
  if (torso === undefined) return;
  const searchLeft = Math.max(0, Math.floor(torso) - distance(0.077));
  const searchRight = Math.min(width - 1, Math.ceil(torso) + distance(0.077));
  const crown = crownTop(alpha, width, subject.top, searchLeft, searchRight, subjectHeight);
  const crownCenter = visibleCenter(alpha, width, searchLeft, searchRight, crown + distance(0.015), crown + distance(0.038), 60);
  let headCenter = torso + ((crownCenter ?? torso) - torso) * 0.65;
  if (subject.top - crown > distance(0.014)) {
    // When only a sliver of the crown remains, use the stable body position.
    const frameCenter = width / 2;
    headCenter = Math.abs(torso - frameCenter) <= distance(0.04) ? frameCenter : torso;
  }
  const center = Math.round(headCenter);
  const coreLeft = Math.max(0, center - distance(0.025));
  const coreRight = Math.min(width - 1, center + distance(0.025));
  const coreTop = crown + distance(0.037);
  const coreBottom = crown + distance(0.1);
  const top = Math.max(0, crown - distance(0.044));
  const bottom = crown + distance(0.18);
  const taper = Math.max(3, distance(0.025));
  const inset = Math.max(2, distance(0.004));

  for (const scale of [0.42, 0.39]) {
    if (!weakHead(alpha, width, coreLeft, coreRight, coreTop, coreBottom)) break;
    const cropHeight = Math.min(height - top, distance(scale));
    const cropWidth = Math.min(width, Math.round(cropHeight * 0.674));
    const left = Math.max(0, Math.min(width - cropWidth, Math.round(center - cropWidth / 2)));
    const upperBody = await sharp(rgba, { raw: { width, height, channels: 4 } })
      .extract({ left, top, width: cropWidth, height: cropHeight }).raw().toBuffer();
    const portrait = await predict(upperBody, cropWidth, cropHeight);
    const limit = Math.min(cropHeight, bottom - top);
    for (let y = 0; y < limit; y++) {
      const weight = Math.min(1, (limit - y) / taper);
      for (let x = Math.max(0, searchLeft - left); x <= Math.min(cropWidth - 1, searchRight - left); x++) {
        const local = y * cropWidth + x;
        const value = portrait.readUInt8(local);
        if (value < 5) continue;
        const global = (top + y) * width + left + x;
        const original = alpha.readUInt8(global);
        const interior = value >= 190 && x >= inset && x < cropWidth - inset && y >= inset && y < cropHeight - inset &&
          portrait.readUInt8(local - inset) >= 170 && portrait.readUInt8(local + inset) >= 170 &&
          portrait.readUInt8(local - inset * cropWidth) >= 170 && portrait.readUInt8(local + inset * cropWidth) >= 170;
        const recovered = interior || value > 250 ? 255 : value;
        if (recovered > original) {
          alpha[global] = Math.min(rgba.readUInt8(global * 4 + 3), Math.round(original + (recovered - original) * weight));
        }
      }
    }
  }
}
