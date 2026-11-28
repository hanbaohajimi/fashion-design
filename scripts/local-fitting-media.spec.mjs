import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { createFittingMediaProxy } from "./local-fitting-media.mjs";

const assetId = "51196338-2bcf-4c5f-8806-df11ad8d46eb";
const key = "a".repeat(64);
const route = `/fitting-room/provider-input/${assetId}?key=${key}`;

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

test("the fitting relay forwards only the signed image route and keeps the original bytes", async t => {
  const received = [];
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const api = createServer((req, res) => {
    received.push({ path: req.url, method: req.method, cookie: req.headers.cookie });
    if (req.url !== route) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "image/png", "Content-Length": bytes.length }).end(bytes);
  });
  const apiPort = await listen(api);
  const proxy = createFittingMediaProxy(apiPort);
  t.after(() => {
    proxy.close();
    api.close();
  });
  const base = `http://127.0.0.1:${await listen(proxy)}`;

  const result = await fetch(base + "/api" + route, { headers: { Cookie: "local-session=secret" } });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "private, no-store");
  assert.equal(result.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes);
  assert.equal((await fetch(base + "/api" + route, { method: "HEAD" })).status, 200);

  assert.equal((await fetch(base + "/api/projects")).status, 404);
  assert.equal((await fetch(base + "/api" + route, { method: "POST" })).status, 404);
  assert.equal((await fetch(base + "/api" + route + "&extra=1")).status, 404);
  assert.equal((await fetch(base + "/api" + route.replace(key, "bad"))).status, 404);
  const forged = route.replace(key, "b".repeat(64));
  assert.equal((await fetch(base + "/api" + forged)).status, 404);
  assert.deepEqual(received, [
    { path: route, method: "GET", cookie: undefined },
    { path: route, method: "HEAD", cookie: undefined },
    { path: forged, method: "GET", cookie: undefined },
  ]);
});

test("the public relay does not pass through a non-image response", async t => {
  const api = createServer((_req, res) => res.writeHead(200, { "Content-Type": "text/html" }).end("upstream data"));
  const proxy = createFittingMediaProxy(await listen(api));
  t.after(() => {
    proxy.close();
    api.close();
  });
  const base = `http://127.0.0.1:${await listen(proxy)}`;
  const result = await fetch(base + "/api" + route);
  assert.equal(result.status, 502);
  assert.equal(await result.text(), "");
});
