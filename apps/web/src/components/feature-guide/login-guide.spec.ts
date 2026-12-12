// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { clearLoginGuide, hasLoginGuide, rememberLoginGuide } from "./login-guide";

afterEach(() => clearLoginGuide());

it("retains the login request while the page is loading and matches only its account", () => {
  rememberLoginGuide("recording-owner");
  expect(hasLoginGuide("another-owner")).toBe(false);
  expect(hasLoginGuide("recording-owner")).toBe(true);
  expect(hasLoginGuide("recording-owner")).toBe(true);
  clearLoginGuide();
  expect(hasLoginGuide("recording-owner")).toBe(false);
});
