import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export function readHeicPanel() {
  // This HEVC image stores an irot rotation and a semi-transparent green quadrant.
  return readFile(resolve(__dirname, "../../../../tests/fixtures/upload/color-panel-mif1.heic"));
}

export function readFullResolutionHeicPanel() {
  return readFile(resolve(__dirname, "../../../../tests/fixtures/upload/full-resolution-panel.heic"));
}
