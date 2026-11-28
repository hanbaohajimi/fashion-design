import assert from "node:assert/strict";
import test from "node:test";
import { resolveLocalStartConfig } from "./local-start-config.mjs";

test("uses the default local ports when startup addresses are absent", () => {
  assert.deepEqual(resolveLocalStartConfig({}), {
    webUrl: "http://localhost:3000",
    webPort: 3000,
    apiPort: 3001,
    apiInternalUrl: "http://127.0.0.1:3001",
  });
});

test("derives the Web port and browser URL from the configured sign-in origin", () => {
  assert.deepEqual(resolveLocalStartConfig({
    APP_ORIGIN: "http://localhost:13000/",
    API_PORT: "13001",
    API_INTERNAL_URL: "http://127.0.0.1:13001",
  }), {
    webUrl: "http://localhost:13000",
    webPort: 13000,
    apiPort: 13001,
    apiInternalUrl: "http://127.0.0.1:13001",
  });
  const ipv6 = resolveLocalStartConfig({ APP_ORIGIN: "http://[::1]:13000", API_PORT: "13001" });
  assert.equal(ipv6.webUrl, "http://[::1]:13000");
  assert.equal(ipv6.apiInternalUrl, "http://127.0.0.1:13001");
});

test("rejects origins that cannot be opened by the local HTTP development server", () => {
  for (const APP_ORIGIN of ["", "https://localhost:13000", "http://example.com:13000", "http://localhost:0", "http://localhost:13000/login"]) {
    assert.throws(() => resolveLocalStartConfig({ APP_ORIGIN }), /APP_ORIGIN/u);
  }
});

test("rejects invalid and conflicting API ports before starting services", () => {
  for (const API_PORT of ["", "0", "65536", "3e3", "3000"]) {
    assert.throws(() => resolveLocalStartConfig({ API_PORT }), /API_PORT/u);
  }
  assert.throws(() => resolveLocalStartConfig({
    API_PORT: "13001",
    API_INTERNAL_URL: "http://127.0.0.1:3001",
  }), /API_INTERNAL_URL/u);
});
