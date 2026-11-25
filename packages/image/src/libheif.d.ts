declare module "libheif-js/wasm-bundle" {
  interface Pixels {
    data: Uint8ClampedArray;
    width: number;
    height: number;
  }
  interface ImageHandle {
    handle: unknown;
    get_width(): number;
    get_height(): number;
    display(target: Pixels, callback: (pixels: Pixels | null) => void): void;
    free(): void;
  }
  const libheif: {
    ready: Promise<unknown>;
    HeifDecoder: new () => { decode(input: Uint8Array): ImageHandle[]; decoder?: { delete(): void } };
    heif_image_handle_is_primary_image(handle: unknown): number;
  };
  export default libheif;
}
