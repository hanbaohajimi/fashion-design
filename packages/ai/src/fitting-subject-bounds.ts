export interface FittingSubjectRows {
  top: number;
  bottom: number;
}

export function fittingSubjectRows(alpha: Buffer, width: number, height: number): FittingSubjectRows | undefined {
  if (width < 8) return undefined;
  const minimum = Math.max(3, width * 0.012);
  let top = height;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    let opaque = 0;
    for (let x = 0; x < width; x++) if (alpha.readUInt8(y * width + x) >= 200) opaque++;
    if (opaque >= minimum) {
      top = Math.min(top, y);
      bottom = y;
    }
  }
  return bottom > top ? { top, bottom } : undefined;
}
