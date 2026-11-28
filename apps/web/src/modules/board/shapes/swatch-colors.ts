/**
 * Multi-colour swatch model.
 *
 * Small swatches use one row. Larger palettes share the material contract's
 * twelve-colour limit and wrap within the card's existing bounds.
 *
 * Legacy shapes only carry the scalar `color` / `label` props. `getSwatchColors`
 * transparently upgrades those to a single-entry list, and every write mirrors
 * entry 0 back onto the scalar props so existing consumers (role inspector,
 * palette API) keep working.
 */

export interface SwatchColor {
  readonly id: string;
  readonly color: string;
  readonly label: string;
}

// ---------------------------------------------------------------------------
// Layout geometry — shared by the shape util, the tool rail and the toolbar
// ---------------------------------------------------------------------------
export const SWATCH_MAX_COLORS = 12;
const SWATCH_COLUMNS = 4;

/** Mirrors `.swatchBody` horizontal padding in shapes.module.css. */
export const SWATCH_PADDING_X = 20;
/** Natural width of one colour cell before flex distribution. */
export const SWATCH_BLOCK_WIDTH = 104;
/** Mirrors `.swatchColorRow` gap. */
export const SWATCH_BLOCK_GAP = 10;
/** Mirrors `.swatchAddCell` width. */
export const SWATCH_ADD_WIDTH = 40;
/** Balanced card height: longer chips with enough room for readable labels. */
export const SWATCH_HEIGHT = 200;

function rowWidth(columns: number, count: number): number {
  const blocks = columns * SWATCH_BLOCK_WIDTH + (columns - 1) * SWATCH_BLOCK_GAP;
  const addButton = count < SWATCH_MAX_COLORS ? SWATCH_BLOCK_GAP + SWATCH_ADD_WIDTH : 0;
  return SWATCH_PADDING_X * 2 + blocks + addButton;
}

const cardHeight = (rows: number) => SWATCH_HEIGHT + (rows - 1) * 150;
export function computeSwatchWidth(count: number): number {
  return rowWidth(Math.max(1, Math.min(SWATCH_COLUMNS, count)), count);
}
export function computeSwatchHeight(count: number): number {
  return cardHeight(Math.max(1, Math.ceil(count / SWATCH_COLUMNS)));
}

/** Optimize readability inside saved geometry, including older wide, single-row cards. */
export function swatchGrid(count: number, width: number, height: number) {
  count = Math.max(1, count);
  let columns = Math.min(SWATCH_COLUMNS, count);
  let scale = Math.min(width / rowWidth(columns, count), height / cardHeight(Math.ceil(count / columns)));
  for (let next = columns + 1; next <= count; next++) {
    const candidate = Math.min(width / rowWidth(next, count), height / cardHeight(Math.ceil(count / next)));
    if (candidate > scale) { columns = next; scale = candidate; }
  }
  return { columns, rows: Math.ceil(count / columns), scale: Math.max(.01, scale) };
}

// ---------------------------------------------------------------------------
// HEX normalization
// ---------------------------------------------------------------------------
const HEX_PATTERN = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Returns a lowercase `#rrggbb` string, or null when the input is not a hex colour. */
export function normalizeSwatchHex(value: string): string | null {
  const match = HEX_PATTERN.exec(value.trim());
  if (!match) {
    return null;
  }
  const body = match[1] ?? "";
  const full =
    body.length === 3
      ? body
          .split("")
          .map((char) => `${char}${char}`)
          .join("")
      : body;
  return `#${full.toLowerCase()}`;
}

// ---------------------------------------------------------------------------
// Entry helpers
// ---------------------------------------------------------------------------
export function createSwatchColorId(): string {
  return `sc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function createSwatchColor(color: string, label: string): SwatchColor {
  return {
    id: createSwatchColorId(),
    color: normalizeSwatchHex(color) ?? "#c3b49c",
    label,
  };
}

/** Server materials store hex/name pairs. Reuse only identical local entries,
 * once per occurrence, so a refresh cannot redirect an open editor to another colour. */
export function projectSwatchColors(colors: readonly { hex: string; name: string }[], previous: readonly SwatchColor[]) {
  const unmatched = [...previous];
  return colors.map(({ hex, name }) => {
    const color = normalizeSwatchHex(hex);
    const index = unmatched.findIndex(item => item.color === color && item.label === name);
    if (index < 0) return createSwatchColor(hex, name);
    const [existing] = unmatched.splice(index, 1);
    return existing ?? createSwatchColor(hex, name);
  });
}

interface SwatchColorSource {
  readonly color: string;
  readonly colors?: readonly SwatchColor[] | undefined;
  readonly label: string;
}

/** Reads the colour list, upgrading legacy single-colour props on the fly. */
export function getSwatchColors(
  props: SwatchColorSource,
): readonly SwatchColor[] {
  const stored = props.colors;
  if (stored && stored.length > 0) {
    return stored;
  }
  return [
    {
      id: "sc-legacy-0",
      color: normalizeSwatchHex(props.color) ?? "#d94f2b",
      label: props.label,
    },
  ];
}

/** Default label for a newly appended entry. */
export function nextSwatchColorLabel(existingCount: number): string {
  return `色彩 ${existingCount + 1}`;
}
