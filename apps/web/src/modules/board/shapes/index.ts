import { FrameShapeUtil } from "./FrameShape";
import { FabricShapeUtil } from "./FabricShape";
import { ImageShapeUtil } from "./ImageShape";
import { SwatchShapeUtil } from "./SwatchShape";
import { MediaShapeUtil } from "./MediaShape";
import { TextShapeUtil } from "./TextShape";

export {
  FABRIC_SHAPE_TYPE,
  FRAME_SHAPE_TYPE,
  IMAGE_SHAPE_TYPE,
  createFinalizedSketchImageRecord,
  isBoardShape,
  normalizeHexColor,
  SWATCH_SHAPE_TYPE,
  type BoardShape,
  type FabricShape,
  type ImageShape,
  type SwatchShape,
} from "./shape-types";

export {
  computeSwatchWidth,
  createSwatchColor,
  getSwatchColors,
  normalizeSwatchHex,
  SWATCH_HEIGHT,
  SWATCH_MAX_COLORS,
  type SwatchColor,
} from "./swatch-colors";

export const boardShapeUtils = [
  ImageShapeUtil,
  TextShapeUtil,
  SwatchShapeUtil,
  FrameShapeUtil,
  FabricShapeUtil,
  MediaShapeUtil,
] as const;
