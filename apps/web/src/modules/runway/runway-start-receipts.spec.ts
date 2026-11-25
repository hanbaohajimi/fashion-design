// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { runwayStartReceipts } from "./runway-start-receipts";

afterEach(() => sessionStorage.clear());

it("旧页面的迟到回执只清理匹配的启动意图，保留新页面的请求", () => {
  const firstPage = runwayStartReceipts("owner", "project");
  const first = firstPage.begin("show", 1);
  const nextPage = runwayStartReceipts("owner", "project");
  expect(nextPage.read("show")).toEqual(first);
  nextPage.clear("show", first);
  const newer = nextPage.begin("show", 2);
  firstPage.clear("show", first);
  expect(runwayStartReceipts("owner", "project").read("show")).toEqual(newer);
  expect(runwayStartReceipts("other", "project").read("show")).toBeNull();
  expect(runwayStartReceipts("owner", "other-project").read("show")).toBeNull();
});
