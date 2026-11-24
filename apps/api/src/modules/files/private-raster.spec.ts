import { describe, expect, it, vi } from "vitest";
import { MAX_IMAGE_BYTES } from "./files.schemas";
import { readPrivateRaster } from "./private-raster";

function stored(contentType: string, contentLength: number) {
  return {
    head: vi.fn().mockResolvedValue({ contentType, contentLength }),
    readPrefix: vi.fn().mockResolvedValue(Uint8Array.from([1, 2, 3])),
  };
}

describe("private raster reads", () => {
  it("returns the exact bounded bytes and raster MIME type", async () => {
    const storage = stored("image/webp", 3);
    const image = await readPrivateRaster(storage, "picture.webp");
    expect(image).toEqual({ body: Buffer.from([1, 2, 3]), contentType: "image/webp" });
    expect(storage.readPrefix).toHaveBeenCalledWith("picture.webp", 3);
  });

  it.each([
    ["image/svg+xml", 3, 415],
    ["image/png", MAX_IMAGE_BYTES + 1, 413],
  ] as const)("rejects unsafe type or size before reading %s", async (type, size, status) => {
    const storage = stored(type, size);
    await expect(readPrivateRaster(storage, "image")).rejects.toMatchObject({ status });
    expect(storage.readPrefix).not.toHaveBeenCalled();
  });

  it("rejects truncated data before returning the response", async () => {
    await expect(readPrivateRaster(stored("image/png", 4), "picture.png"))
      .rejects.toMatchObject({ status: 503 });
  });
});
