import { PassThrough, Readable } from "node:stream";
import type { Response } from "express";
import { expect, it, vi } from "vitest";
import { RunwayController } from "./runway.controller";
import type { RunwayService } from "./runway.service";
import type { RunwayStorage } from "./runway-storage.service";

const user = { userId: "viewer", authUserId: "authorized", email: "viewer@example.invalid" };
function fixture() {
  const media = vi.fn().mockResolvedValue({ sizeBytes: 10, mimeType: "video/mp4", objectKey: "private/video", originalName: "成片.mp4" });
  const get = vi.fn();
  const api = new RunwayController({ media } as unknown as RunwayService, { get } as unknown as RunwayStorage);
  const sink = Object.assign(new PassThrough(), { set: vi.fn().mockReturnThis(), status: vi.fn().mockReturnThis() });
  return { sink, media, get, content: (range?: string) => api.content(user, "p", "r", range, undefined, sink as unknown as Response) };
}

it.each([
  [undefined, 0, undefined], [undefined, 7, undefined], [undefined, undefined, undefined],
  ["bytes=2-4", 3, "bytes 2-4/8"], ["bytes=2-4", 3, "bytes 0-2/10"],
  ["bytes=2-4", 2, "bytes 2-4/10"], ["bytes=2-4", 3, undefined],
] as const)("不发出不相符的媒体响应头并销毁读取流：%s %s %s", async (range, length, returnedRange) => {
  const { sink, get, content } = fixture();
  const body = Readable.from(["abc"]);
  get.mockResolvedValue({ Body: body, ContentLength: length, ContentRange: returnedRange });
  await expect(content(range)).rejects.toMatchObject({ status: 503 });
  expect(body.destroyed).toBe(true);
  expect(sink.status).not.toHaveBeenCalled();
  expect(sink.set).not.toHaveBeenCalledWith(expect.objectContaining({ "Content-Type": "video/mp4" }));
});

it("权限与不可满足的请求区间先于存储读取；合法区间的存储异常可重试", async () => {
  const { content, media, get, sink } = fixture();
  media.mockRejectedValueOnce(new Error("deny"));
  await expect(content()).rejects.toThrow("deny");
  await content("bytes=10-");
  expect(get).not.toHaveBeenCalled();
  expect(sink.status).toHaveBeenCalledWith(416);
  expect(sink.set).toHaveBeenCalledWith("Content-Range", "bytes */10");
  const next = fixture();
  next.get.mockRejectedValue(new Error("InvalidRange from truncated object"));
  await expect(next.content("bytes=9-")).rejects.toMatchObject({ status: 503 });
});

it("客户端离开后中止等待的存储 GET，并销毁已迟到的响应流", async () => {
  const { content, get, sink } = fixture();
  const body = Readable.from(["0123456789"]);
  let release!: () => void;
  get.mockImplementation(() => new Promise(resolve => { release = () => resolve({ Body: body, ContentLength: 10 }); }));
  const work = content();
  await vi.waitFor(() => expect(get).toHaveBeenCalledOnce());
  sink.destroy();
  await vi.waitFor(() => expect((get.mock.calls[0]?.[2] as AbortSignal).aborted).toBe(true));
  release();
  await work;
  expect(body.destroyed).toBe(true);
  expect(sink.status).not.toHaveBeenCalled();
});
