import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startFixture } from "./fixture.mjs";

const extensionDir = process.env.STOPLIGHT_EXTENSION_DIR ?? "/extension";
const evidenceDir = process.env.STOPLIGHT_EVIDENCE_DIR ?? "/evidence";
const chromePath = process.env.STOPLIGHT_CHROME_BIN ?? "/ms-playwright/chromium-1254/chrome-linux-arm64/chrome";
const quietMs = 750;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
function receiptError(error) {
  return String(error.message ?? error).split("\n", 1)[0]
    .replace(/chrome-extension:\/\/[a-p]{32}/g, "extension")
    .replace(/127\.0\.0\.1:\d+/g, "loopback")
    .slice(0, 240);
}
const receipt = {
  status: "INCOMPLETE",
  surface: "Stoplight extension page in headless Linux Chromium",
  startedAt: new Date().toISOString(),
  environment: { platform: process.platform, arch: process.arch, node: process.version },
  cases: [],
};

async function until(label, inspect, timeoutMs = 10_000) {
  const end = performance.now() + timeoutMs;
  let last;
  do {
    try {
      last = await inspect();
      if (last) return last;
    } catch (error) {
      last = error.message;
    }
    await sleep(50);
  } while (performance.now() < end);
  throw new Error(`Timed out waiting for ${label}. Last observation: ${JSON.stringify(last)}`);
}

async function startCdp(profile, browserProcess) {
  const endpoint = await until("Chromium debugging endpoint", () => {
    if (browserProcess.exitCode !== null) {
      throw new Error(`Chromium exited ${browserProcess.exitCode}`);
    }
    return readFile(join(profile, "DevToolsActivePort"), "utf8");
  }, 15_000);
  const [port, route] = endpoint.trim().split("\n");
  const socket = new WebSocket(`ws://127.0.0.1:${port}${route}`);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Chromium debugging websocket timeout")), 5_000);
    socket.addEventListener("open", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("Chromium debugging websocket failed"));
    }, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    const request = pending.get(message.id);
    if (!request) return;
    clearTimeout(request.timer);
    pending.delete(message.id);
    if (message.error) request.reject(new Error(`${request.method}: ${message.error.message}`));
    else request.resolve(message.result);
  });
  socket.addEventListener("close", () => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error(`Chromium closed during ${request.method}`));
    }
    pending.clear();
  });

  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Chromium debugging command timed out: ${method}`));
      }, 6_000);
      pending.set(id, { method, timer, resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  return { send, close: () => socket.close() };
}

async function exercise(fixture, cdp) {
  const { send } = cdp;
  const { paths, receipts, url, original, edited } = fixture;
  const fixtureUrl = new URL(url).href;
  assert.equal(new URL(fixtureUrl).hostname, "127.0.0.1");
  const pathFor = (key) => new URL(paths[key], fixtureUrl).pathname;
  const expectedOriginal = Buffer.from(original);
  const expectedEdited = Buffer.from(edited);
  receipt.expectedPayloads = {
    original: { bytes: expectedOriginal.length, sha256: sha256(expectedOriginal) },
    edited: { bytes: expectedEdited.length, sha256: sha256(expectedEdited) },
  };

  const targets = async () => (await send("Target.getTargets")).targetInfos;
  const attach = async (targetId) => (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  async function evaluate(session, expression) {
    const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, session);
    if (reply.exceptionDetails) {
      throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    }
    return reply.result.value;
  }

  function text(session, selector) {
    return evaluate(session, `document.querySelector(${JSON.stringify(selector)})?.textContent?.trim()`);
  }

  async function click(session, selector) {
    const point = await evaluate(session, `(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element || element.disabled || !element.checkVisibility()) throw new Error("Cannot click the requested control");
      element.scrollIntoView({ block: "nearest" });
      const rect = element.getBoundingClientRect();
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      if (!element.contains(document.elementFromPoint(x, y))) throw new Error("Control is covered");
      return { x, y };
    })()`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, session);
    }
  }

  const worker = await until("Stoplight worker", async () => (await targets()).find(
    ({ type, url: targetUrl }) => type === "service_worker" && /^chrome-extension:\/\/[a-p]{32}\/assets\/background\.js$/.test(targetUrl),
  ));
  const extensionOrigin = worker.url.slice(0, worker.url.indexOf("/assets/"));
  const { targetId: siteId } = await send("Target.createTarget", { url: fixtureUrl });
  const site = await attach(siteId);
  await until("fixture controls", () => evaluate(site, '!!document.querySelector("#unchanged")'));
  const { targetId: panelId } = await send("Target.createTarget", { url: extensionOrigin + "/sidepanel.html" });
  const panel = await attach(panelId);
  await until("Stoplight controls", () => evaluate(panel, '!!document.querySelector("#arm-button")'));
  await send("Target.activateTarget", { targetId: siteId });
  await evaluate(panel, 'window.dispatchEvent(new Event("focus"))');
  await until("reviewed fixture URL", async () => await text(panel, "#arm-target-url") === fixtureUrl);
  const browser = await send("Browser.getVersion");
  receipt.environment.browser = browser.product;
  receipt.identity = await evaluate(panel, `(() => {
    const manifest = chrome.runtime.getManifest();
    return { version: manifest.version, versionName: manifest.version_name };
  })()`);

  await click(panel, "#arm-button");
  await until("armed fixture URL", async () => await text(panel, "#arm-button-label") === "Armed" &&
    await text(panel, "#tab-url") === fixtureUrl);
  receipt.armed = true;

  const queuePaths = () => evaluate(panel, 'Array.from(document.querySelectorAll(".queue-item strong"), item => item.textContent.trim())');
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

  async function waitForQueue(keys) {
    const expected = keys.map(pathFor);
    await until(`queue for ${keys.join(", ")}`, async () => same(await queuePaths(), expected));
  }

  async function observeReceiverCount(count) {
    const start = performance.now();
    while (performance.now() - start < quietMs) {
      assert.equal(receipts.length, count);
      await sleep(25);
    }
    assert.equal(receipts.length, count);
    return Math.round(performance.now() - start);
  }

  async function confirmDelivery({ caseName, keys, before, body, heldMs, extra = {} }) {
    const expectedStatus = keys.map(() => "201").join(",");
    await until(`${caseName} HTTP ${expectedStatus}`, async () => await text(site, `#${caseName}-status`) === expectedStatus);
    await waitForQueue([]);
    const settledMs = await observeReceiverCount(before + keys.length);
    const received = receipts.slice(before);
    assert.deepEqual(received.map(({ path }) => path), keys.map(pathFor));
    for (const item of received) {
      assert.ok(Buffer.isBuffer(item.body) && item.body.equals(body), `Unexpected request bytes at ${item.path}`);
    }
    receipt.cases.push({
      case: caseName,
      heldMs,
      receiverCountWhileHeld: 0,
      statusCodes: keys.map(() => 201),
      deliveryCount: received.length,
      finalQueueCount: 0,
      settledMs,
      deliveries: received.map(({ path, body }) => ({ path, bytes: body.length, sha256: sha256(body) })),
      ...extra,
    });
  }

  async function begin(caseName, keys) {
    const before = receipts.length;
    await click(site, `#${caseName}`);
    await waitForQueue(keys);
    return { before, heldMs: await observeReceiverCount(before) };
  }

  const unchangedHold = await begin("unchanged", ["unchanged"]);
  assert.equal(await evaluate(panel, 'document.querySelector("#body-editor").value'), original);
  await click(panel, "#continue-unchanged-button");
  await confirmDelivery({
    caseName: "unchanged", keys: ["unchanged"], body: expectedOriginal, ...unchangedHold,
  });

  const editedHold = await begin("edited", ["edited"]);
  await click(panel, "#body-editor");
  await evaluate(panel, 'document.querySelector("#body-editor").select()');
  await send("Input.insertText", { text: edited }, panel);
  await until("request draft is edited", async () => await text(panel, "#request-phase") === "edited, held" &&
    await evaluate(panel, 'document.querySelector("#body-editor").value') === edited);
  assert.equal(receipts.length, editedHold.before);
  await click(panel, "#continue-edited-button");
  await confirmDelivery({ caseName: "edited", keys: ["edited"], body: expectedEdited, ...editedHold });

  const fifoKeys = ["first", "second"];
  const queueHold = await begin("queue", fifoKeys);
  assert.equal(await text(panel, "#play-all-button"), "Play All Originals");
  await click(panel, "#play-all-button");
  await confirmDelivery({
    caseName: "queue", keys: fifoKeys, body: expectedOriginal, ...queueHold,
    extra: { fifoVerified: true },
  });
  await click(panel, "#detach-button");
  await until("detached", async () => (await text(panel, "#status-pill"))?.toLowerCase() === "detached");
  receipt.detached = true;
  receipt.receiverCount = receipts.length;
  assert.equal(receipt.receiverCount, 4);
}

let fixture;
let browserProcess;
let browserExit;
let cdp;
await mkdir(evidenceDir, { recursive: true });

try {
  fixture = await startFixture();
  const worker = await readFile(join(extensionDir, "assets/background.js"));
  const panel = await readFile(join(extensionDir, "assets/sidepanel.js"));
  const manifest = await readFile(join(extensionDir, "manifest.json"));
  receipt.assetSha256 = {
    worker: sha256(worker),
    panel: sha256(panel),
    manifest: sha256(manifest),
  };
  const profile = await mkdtemp(join(tmpdir(), "stoplight-d4-"));
  browserProcess = spawn(chromePath, [
    "--headless=new",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-sync",
    "--no-proxy-server",
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    `--disable-extensions-except=${extensionDir}`,
    `--load-extension=${extensionDir}`,
    "about:blank",
  ], { stdio: "ignore" });
  browserExit = new Promise((resolve) => {
    browserProcess.once("exit", (code, signal) => resolve({ code, signal }));
    browserProcess.once("error", (error) => resolve({ error: error.code ?? error.message }));
  });
  cdp = await Promise.race([
    startCdp(profile, browserProcess),
    browserExit.then((exit) => { throw new Error(`Chromium terminated during startup: ${JSON.stringify(exit)}`); }),
  ]);
  await exercise(fixture, cdp);
  receipt.status = "PASS";
} catch (error) {
  receipt.status = "FAIL";
  receipt.error = receiptError(error);
  process.exitCode = 1;
} finally {
  if (cdp) {
    await cdp.send("Browser.close").catch(() => {});
    cdp.close();
  }
  if (browserProcess) {
    let shutdown = await Promise.race([browserExit, sleep(3_000).then(() => null)]);
    if (!shutdown) {
      browserProcess.kill("SIGKILL");
      shutdown = await Promise.race([browserExit, sleep(1_000).then(() => null)]);
    }
    receipt.browserShutdown = shutdown;
    if (shutdown?.code !== 0 || shutdown.signal !== null) {
      receipt.status = "FAIL";
      process.exitCode = 1;
    }
  }
  if (fixture) {
    try {
      await fixture.close();
      receipt.fixtureClosed = true;
    } catch (error) {
      receipt.fixtureClosed = false;
      receipt.cleanupError = receiptError(error);
      receipt.status = "FAIL";
      process.exitCode = 1;
    }
  }
  receipt.finishedAt = new Date().toISOString();
  await writeFile(join(evidenceDir, "stoplight-browser.json"), JSON.stringify(receipt, null, 2) + "\n");
  console.log(`Stoplight browser QA: ${receipt.status}`);
}
