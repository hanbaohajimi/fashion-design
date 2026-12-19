import { expect, it, vi } from "vitest";
import { installRandomUUID } from "./browser-uuid";

it("保留原生 UUID 方法，重复初始化不覆盖已安装的方法", () => {
  const native = vi.fn();
  const provider = { randomUUID: native } as unknown as Crypto;
  installRandomUUID(provider);
  expect(provider.randomUUID).toBe(native);
});

it("桌面预览缺少 randomUUID 时，每次调用都生成符合版本和变体要求的新编号", () => {
  const getRandomValues = vi.fn((bytes: Uint8Array) => bytes.fill(0))
    .mockImplementationOnce(bytes => bytes.fill(255));
  const provider = { getRandomValues } as unknown as Crypto;
  installRandomUUID(provider);
  const installed = provider.randomUUID;
  installRandomUUID(provider);
  expect(provider.randomUUID).toBe(installed);
  expect(provider.randomUUID()).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
  expect(provider.randomUUID()).toBe("00000000-0000-4000-8000-000000000000");
  expect(getRandomValues).toHaveBeenCalledTimes(2);
});
