import { expect, test } from "@playwright/test";

import { PORT_NAME, type WorkerEvent } from "../../src/shared/types";
import {
  armCurrentTabFromSidePanel,
  continueEditedFromSidePanel,
  continueUnchangedFromSidePanel,
  launchStoplightHarness,
  playAllFromSidePanel,
  setTextAreaValue,
  spreadJson,
  startFixtureRequest,
  TestServer,
  waitForFixtureRequest,
  waitForServiceWorker,
  waitForText,
} from "./support";

test.describe("Stoplight extension smoke", () => {
  test("loads the unpacked extension shell and background worker", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      expect(harness.extensionId).toMatch(/^[a-p]{32}$/);

      await expect(harness.sidePanel.locator("#app")).toBeVisible();
      await expect(harness.sidePanel.locator("#arm-button")).toBeVisible();
      await expect(harness.sidePanel.locator("#arm-target-title")).toBeVisible();
      await expect(harness.sidePanel.locator("#request-phase")).toBeVisible();
      await expect(harness.sidePanel.locator("#play-all-button")).toBeDisabled();
      await expect(harness.sidePanel.locator("#origin-settings > summary")).toBeVisible();
      await expect(harness.sidePanel.locator("#allowlist-input")).toBeHidden();
      // One setting for every site, so it sits outside the per-site allowlist box.
      await expect(harness.sidePanel.getByRole("checkbox", { name: "Also hold reads (GET, HEAD)" })).toBeVisible();
      await expect(harness.sidePanel.locator(".detail-panel")).toBeHidden();
      await waitForText(harness.sidePanel, "#status-pill", "idle");

      await waitForServiceWorker(
        harness.context,
        `chrome-extension://${harness.extensionId}/assets/background.js`,
      );
    } finally {
      await harness.close();
    }
  });
});

test.describe("Stoplight extension release flows", () => {
  test("arms the shown website target when the extension panel tab is active", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;

      await targetPage.bringToFront();
      await sidePanel.bringToFront();
      await sidePanel.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(sidePanel.locator("#arm-target-title")).toContainText("Stoplight Test");
      await expect(sidePanel.locator("#arm-target-status")).toContainText("ready");

      await sidePanel.locator("#arm-button").click();

      await waitForText(sidePanel, "#status-pill", "attached");
      await expect(sidePanel.locator("#tab-url")).toContainText(server.origin);
      await waitForText(sidePanel, "#request-phase", "waiting");
    } finally {
      await harness.close();
    }
  });

  test("arms the active tab and continues an edited request", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;

      const guide = sidePanel.getByText("Try an example edit", { exact: true });
      const practiceLink = sidePanel.getByRole("link", { name: "TestYard Notes" });
      await guide.click();
      await expect(practiceLink).toHaveAttribute("href", "https://testyard.onrender.com/practice/notes");
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      await expect(sidePanel.locator("#tab-url")).toContainText(server.origin);
      await waitForText(sidePanel, "#request-phase", "waiting");
      await expect(practiceLink).toBeVisible();
      server.reset();

      await targetPage.evaluate(() => {
        const win = window as Window & {
          __stoplightEditPromise?: Promise<string>;
        };

        win.__stoplightEditPromise = fetch("/api/edit", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-stoplight": "original",
          },
          body: JSON.stringify({
            status: "original",
          }),
        }).then(async (response) => response.text());
      });

      await expect.poll(() => server.requestsSnapshot.length).toBe(0);
      await expect.poll(() => sidePanel.locator(".queue-item").count()).toBe(1);
      await waitForText(sidePanel, "#request-phase", "held");
      await expect(practiceLink).toBeVisible();
      await guide.press("Enter");
      await expect(practiceLink).toBeHidden();
      await expect(guide).toBeFocused();

      const originalHeaders = await sidePanel.locator("#headers-editor").inputValue();
      const editedHeaders = originalHeaders.replace(
        "x-stoplight: original",
        "x-stoplight: edited",
      );

      await setTextAreaValue(sidePanel, "#headers-editor", editedHeaders);
      await setTextAreaValue(sidePanel, "#body-editor", JSON.stringify({ status: "edited" }));
      await waitForText(sidePanel, "#request-phase", "edited, held");
      await expect(sidePanel.locator("#phase-detail")).toContainText("still held");
      await sidePanel.locator("#continue-edited-button").click();

      await server.waitForRequest((request) => request.path === "/api/edit");
      const [captured] = server.requestsSnapshot;
      expect(captured?.headers["x-stoplight"]).toBe("edited");
      expect(captured?.body).toContain('"status":"edited"');

      await targetPage.evaluate(async () => {
        const win = window as Window & {
          __stoplightEditPromise?: Promise<string>;
        };

        await win.__stoplightEditPromise;
      });

      await expect.poll(() => sidePanel.locator(".queue-item").count()).toBe(0);
      await waitForText(sidePanel, "#request-phase", "forwarded");
      await expect(guide).toBeVisible();
      await expect(practiceLink).toBeHidden();
      await expect(sidePanel.locator("#phase-detail")).toContainText("does not prove remote receipt");
      await waitForText(sidePanel, "#diff-summary", "No request selected.");
    } finally {
      await harness.close();
    }
  });

  test("keeps a held draft when the same tab is armed again", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      const armButton = sidePanel.locator("#arm-button");
      await expect(sidePanel.locator("#arm-target-url")).toHaveText(targetPage.url());
      await expect(armButton).toHaveText("Arm Current Tab");
      await armButton.click();
      await expect(armButton).toHaveText("Armed");
      await expect(armButton).toBeDisabled();

      const original = '{"title":"original"}';
      const edited = '{"title":"café edited"}';
      const request = await startFixtureRequest(targetPage, {
        url: "/api/same-tab-arm",
        headers: { "content-type": "application/json" },
        body: original,
      });
      const queue = sidePanel.locator(".queue-item");
      const body = sidePanel.locator("#body-editor");
      await expect(queue).toHaveCount(1);
      await expect(body).toHaveValue(spreadJson(original));
      await body.fill(edited);
      await expect(sidePanel.locator("#request-phase")).toHaveText("edited, held");
      const heldId = (await queue.getAttribute("data-request-id")) ?? "";
      expect(heldId).not.toBe("");

      await armButton.click({ force: true });
      await server.expectRequestCountToRemain(0);
      await targetPage.bringToFront();

      const armUpdate = await sidePanel.evaluate(async ({ portName, url }) => {
        const tabId = (await chrome.debugger.getTargets())
          .find((entry) => entry.type === "page" && entry.url === url)?.tabId;
        if (tabId === undefined) throw new Error("Could not identify the armed fixture tab.");

        const port = chrome.runtime.connect({ name: portName });
        try {
          return await new Promise<WorkerEvent>((resolve, reject) => {
            let initialTargetTimestamp: number | undefined;
            port.onMessage.addListener((event: WorkerEvent) => {
              if (event.type === "error") {
                reject(new Error(event.message));
                return;
              }
              if (initialTargetTimestamp === undefined) {
                initialTargetTimestamp = event.state.armTarget.updatedAtMs;
                port.postMessage({ type: "armActiveTab", expectedTabId: tabId, expectedTabUrl: url });
              } else if (event.state.armTarget.updatedAtMs !== initialTargetTimestamp) {
                resolve(event);
              }
            });
          });
        } finally {
          port.disconnect();
        }
      }, { portName: PORT_NAME, url: targetPage.url() });
      expect(armUpdate).toMatchObject({
        type: "state",
        state: { debuggerStatus: "attached", queue: [{ id: heldId, body: { text: original } }] },
      });
      await server.expectRequestCountToRemain(0);
      await expect(queue).toHaveCount(1);
      await expect(queue).toHaveAttribute("data-request-id", heldId);
      await expect(body).toHaveValue(edited);
      await expect(armButton).toBeDisabled();

      await sidePanel.locator("#continue-edited-button").click();
      expect(await waitForFixtureRequest(targetPage, request)).toMatchObject({ ok: true, status: 200 });
      expect(server.requestsSnapshot).toMatchObject([{
        method: "POST", path: "/api/same-tab-arm", bodyBytes: [...Buffer.from(edited)],
      }]);
      await server.expectRequestCountToRemain(1);
      await expect(queue).toHaveCount(0);
    } finally {
      await harness.close();
    }
  });

  test("switches to a different tab after showing the effect on held traffic", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { context, server, sidePanel, targetPage } = harness;
      const otherTab = await context.newPage();
      await otherTab.goto(server.url("/?tab=second"));
      await targetPage.bringToFront();
      await expect(sidePanel.locator("#arm-target-url")).toHaveText(targetPage.url());
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      server.reset();

      const original = "held on the first tab";
      const first = await startFixtureRequest(targetPage, { url: "/api/first-tab", body: original });
      const queue = sidePanel.locator(".queue-item");
      await expect(queue.locator("strong")).toHaveText("/api/first-tab");
      await sidePanel.locator("#body-editor").fill("unsent draft on the first tab");
      await expect(sidePanel.locator("#request-phase")).toHaveText("edited, held");

      await otherTab.bringToFront();
      await expect(sidePanel.locator("#arm-target-url")).toHaveText(otherTab.url());
      await expect(sidePanel.locator("#tab-url")).toHaveText(targetPage.url());
      const armButton = sidePanel.locator("#arm-button");
      await expect(armButton).toHaveText("Switch to this tab");
      const exitHint = sidePanel.locator("#session-exit-hint");
      await expect(exitHint).toBeVisible();
      await expect(exitHint).toContainText(/originals?/i);
      await expect(exitHint).toContainText(/drafts?/i);
      await server.expectRequestCountToRemain(0);

      await armButton.click();
      await expect(armButton).toHaveText("Armed");
      await expect(armButton).toBeDisabled();
      await expect(sidePanel.locator("#tab-url")).toHaveText(otherTab.url());
      await expect(queue).toHaveCount(0);
      expect(await waitForFixtureRequest(targetPage, first)).toMatchObject({ ok: true, status: 200 });
      expect(server.requestsSnapshot).toMatchObject([{ path: "/api/first-tab", body: original }]);

      const second = await startFixtureRequest(otherTab, { url: "/api/second-tab", body: "held on the second tab" });
      await expect(queue.locator("strong")).toHaveText("/api/second-tab");
      await server.expectRequestCountToRemain(1);
      await continueUnchangedFromSidePanel(sidePanel);
      expect(await waitForFixtureRequest(otherTab, second)).toMatchObject({ ok: true, status: 200 });
      await server.expectRequestCountToRemain(2);
    } finally {
      await harness.close();
    }
  });

  test("labels a CORS preflight and guides the user to the editable POST", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    const api = await TestServer.create();
    const { server, targetPage, sidePanel } = harness;
    const queueItem = sidePanel.locator(".queue-item");
    const detail = sidePanel.locator(".detail-panel");
    try {
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      await setTextAreaValue(sidePanel, "#allowlist-input", `${server.origin}\n${api.origin}`);
      await sidePanel.locator("#save-allowlist-button").click();
      await waitForText(sidePanel, "#allowlist-count", "2 origins");
      const original = '{"title":"original"}';
      const edited = '{"title":"edited"}';
      const key = await startFixtureRequest(targetPage, {
        url: api.url("/api/notes"),
        transport: "xhr",
        headers: { "Content-Type": "application/json" },
        body: original,
      });

      await expect(queueItem).toContainText("OPTIONS");
      await expect(queueItem).toContainText("CORS preflight");
      await expect(detail).toContainText("CORS preflight");
      await expect(detail.getByText(/Continue Unchanged.*POST|POST.*Continue Unchanged/)).toBeVisible();
      await expect(sidePanel.locator("#continue-edited-button")).toBeDisabled();
      // Its headers cannot be edited, but the keyboard still reaches them.
      await sidePanel.locator("#header-settings > summary").press("Enter");
      await sidePanel.keyboard.press("Tab");
      await expect(sidePanel.locator("#headers-editor")).toBeFocused();
      await expect(sidePanel.locator("#headers-editor")).not.toBeEditable();
      await continueUnchangedFromSidePanel(sidePanel);

      await expect(queueItem).toContainText("POST");
      await expect(queueItem).not.toContainText("CORS preflight");
      await expect(detail).not.toContainText("CORS preflight");
      await expect(sidePanel.locator("#body-editor")).toHaveValue(spreadJson(original));
      expect(api.requestsSnapshot).toHaveLength(0);
      await continueEditedFromSidePanel(sidePanel, { bodyText: edited });
      expect(await waitForFixtureRequest(targetPage, key)).toMatchObject({ ok: true, status: 200 });
      expect(api.requestsSnapshot).toMatchObject([{ method: "POST", path: "/api/notes", body: edited }]);

      const ordinary = await startFixtureRequest(targetPage, { url: "/api/options", method: "OPTIONS" });
      await expect(queueItem).toContainText("OPTIONS");
      await expect(queueItem).not.toContainText("CORS preflight");
      await expect(detail).not.toContainText("CORS preflight");
      await continueUnchangedFromSidePanel(sidePanel);
      expect(await waitForFixtureRequest(targetPage, ordinary)).toMatchObject({ ok: true, status: 204 });
      await expect(queueItem).toHaveCount(0);
    } finally {
      await harness.close();
      await api.close();
    }
  });

  test("holds the CORS preflight of a read, then lets the read go at once", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    const api = await TestServer.create();
    const { server, targetPage, sidePanel } = harness;
    const queueItem = sidePanel.locator(".queue-item");
    try {
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      await setTextAreaValue(sidePanel, "#allowlist-input", `${server.origin}\n${api.origin}`);
      await sidePanel.locator("#save-allowlist-button").click();
      await waitForText(sidePanel, "#allowlist-count", "2 origins");
      const key = await startFixtureRequest(targetPage, { url: api.url("/api/list"), method: "GET", headers: { "x-fixture": "needs a preflight" } });

      await expect(queueItem).toContainText("OPTIONS");
      await expect(queueItem).toContainText("CORS preflight");
      await api.expectRequestCountToRemain(0);
      await expect.soft(sidePanel.locator("#preflight-hint")).toHaveText(
        "CORS preflight. Choose Continue Unchanged to check whether the server allows GET. If it does, the GET goes out at once unless Also hold reads is on.",
      );

      await continueUnchangedFromSidePanel(sidePanel);
      expect(await waitForFixtureRequest(targetPage, key)).toMatchObject({ ok: true, status: 200 });
      await expect(queueItem).toHaveCount(0);
      expect(api.requestsSnapshot).toMatchObject([{ method: "GET", path: "/api/list" }]);
    } finally {
      await harness.close();
      await api.close();
    }
  });

  test("edits headers on the selected request from the narrow panel", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    const { server, targetPage, sidePanel } = harness;
    try {
      const viewport = { width: 360, height: 709 };
      await sidePanel.setViewportSize(viewport);
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      const first = await startFixtureRequest(targetPage, { url: "/api/first", body: "first body" });
      const queue = sidePanel.locator(".queue-item");
      await expect(queue).toHaveCount(1);
      await expect(sidePanel.getByRole("button", { name: "Continue Edited", exact: true })).toBeInViewport({ ratio: 1 });
      const second = await startFixtureRequest(targetPage, { url: "/api/second", body: "second body" });
      await expect(queue).toHaveCount(2);

      await queue.nth(1).press("Enter");
      await expect(sidePanel.locator("#detail-title")).toHaveText("/api/second");
      const body = sidePanel.getByLabel("Body payload");
      const headers = sidePanel.getByLabel("Raw headers");
      await expect(body).toBeVisible();
      await expect(body).toHaveValue("second body");
      await expect(sidePanel.locator("#headers-editor")).toBeHidden();
      await sidePanel.locator("#header-settings > summary").press("Enter");
      await expect(headers).toBeVisible();
      expect(await sidePanel.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      await headers.fill((await headers.inputValue()) + "\nx-stoplight-panel: edited");
      await expect(sidePanel.locator("#request-phase")).toHaveText("edited, held");

      await queue.first().press("Enter");
      await expect(body).toHaveValue("first body");
      await queue.nth(1).press("Enter");
      await expect(sidePanel.locator("#request-phase")).toHaveText("edited, held");
      await sidePanel.getByRole("button", { name: "Continue Edited", exact: true }).click();
      expect(await waitForFixtureRequest(targetPage, second)).toMatchObject({ ok: true, status: 200 });
      expect(server.requestsSnapshot).toMatchObject([
        { path: "/api/second", headers: { "x-stoplight-panel": "edited" }, body: "second body" },
      ]);

      await sidePanel.getByRole("button", { name: "Continue Unchanged", exact: true }).click();
      expect(await waitForFixtureRequest(targetPage, first)).toMatchObject({ ok: true, status: 200 });
      expect(server.requestsSnapshot[1].headers).not.toHaveProperty("x-stoplight-panel");
      await expect(sidePanel.locator(".detail-panel")).toBeHidden();
    } finally {
      await harness.close();
    }
  });

  test("continues an edited text request with its body cleared", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      server.reset();

      await targetPage.evaluate(() => {
        const win = window as Window & {
          __stoplightEmptyEditPromise?: Promise<string>;
        };
        win.__stoplightEmptyEditPromise = fetch("/api/empty-edit", {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: "remove this body",
        }).then((response) => response.text());
      });

      await expect(sidePanel.locator(".queue-item strong")).toHaveText("/api/empty-edit");
      expect(server.requestsSnapshot).toHaveLength(0);
      await expect(sidePanel.locator("#body-editor")).toHaveValue("remove this body");
      await setTextAreaValue(sidePanel, "#body-editor", "");
      await waitForText(sidePanel, "#request-phase", "edited, held");
      await sidePanel.locator("#continue-edited-button").click();

      const captured = await server.waitForRequest((request) => request.path === "/api/empty-edit");
      expect(captured.bodyBytes).toEqual([]);
      expect(captured.headers["content-type"]).toBe("text/plain");
      expect(server.requestsSnapshot).toHaveLength(1);
      await targetPage.evaluate(async () => {
        await (window as Window & {
          __stoplightEmptyEditPromise?: Promise<string>;
        }).__stoplightEmptyEditPromise;
      });
      await expect(sidePanel.locator(".queue-item")).toHaveCount(0);
      await waitForText(sidePanel, "#request-phase", "forwarded");
    } finally {
      await harness.close();
    }
  });

  test("detach clears a held request and shows detached phase", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;

      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      server.reset();

      await targetPage.evaluate(() => {
        void fetch("/api/detach", {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ status: "pending" }),
        }).catch(() => undefined);
      });

      await expect.poll(() => sidePanel.locator(".queue-item").count()).toBe(1);
      expect(server.requestsSnapshot).toHaveLength(0);
      await waitForText(sidePanel, "#request-phase", "held");

      await sidePanel.locator("#detach-button").click();

      await waitForText(sidePanel, "#status-pill", "detached");
      await waitForText(sidePanel, "#request-phase", "detached");
      await expect.poll(() => sidePanel.locator(".queue-item").count()).toBe(0);
    } finally {
      await harness.close();
    }
  });

  test("releases queued requests in arrival order", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;

      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      await expect(sidePanel.locator("#tab-url")).toContainText(server.origin);
      server.reset();

      await targetPage.evaluate(() => {
        const win = window as Window & {
          __stoplightQueuePromises?: Array<Promise<string>>;
        };

        win.__stoplightQueuePromises = [
          fetch("/api/queue/1", {
            method: "POST",
            headers: {
              "content-type": "application/json",
            },
            body: JSON.stringify({ order: 1 }),
          }).then(async (response) => response.text()),
          fetch("/api/queue/2", {
            method: "POST",
            headers: {
              "content-type": "application/json",
            },
            body: JSON.stringify({ order: 2 }),
          }).then(async (response) => response.text()),
        ];
      });

      await expect.poll(() => sidePanel.locator(".queue-item").count()).toBe(2);
      expect(server.requestsSnapshot).toHaveLength(0);
      expect(await sidePanel.locator(".queue-item strong").allTextContents()).toEqual([
        "/api/queue/1",
        "/api/queue/2",
      ]);

      await playAllFromSidePanel(sidePanel);
      await server.waitForRequestCount(2);

      expect(server.requestsSnapshot.map((request) => request.path)).toEqual([
        "/api/queue/1",
        "/api/queue/2",
      ]);
      expect(server.requestsSnapshot.map((request) => request.body)).toEqual([
        JSON.stringify({ order: 1 }),
        JSON.stringify({ order: 2 }),
      ]);
      await expect.poll(() => sidePanel.locator(".queue-item").count()).toBe(0);

      await targetPage.evaluate(async () => {
        const win = window as Window & {
          __stoplightQueuePromises?: Array<Promise<string>>;
        };

        await Promise.all(win.__stoplightQueuePromises ?? []);
      });
    } finally {
      await harness.close();
    }
  });

  test("auto-continues static asset requests", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;

      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      await expect(sidePanel.locator("#tab-url")).toContainText(server.origin);
      server.reset();

      await targetPage.evaluate(() => {
        const win = window as Window & {
          __stoplightStaticControlPromise?: Promise<string>;
        };
        win.__stoplightStaticControlPromise = fetch("/api/static-control", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ held: true }),
        }).then((response) => response.text());
      });

      // A held API request proves interception is active while the image loads.
      await expect(sidePanel.locator(".queue-item strong")).toHaveText("/api/static-control");
      expect(server.requestsSnapshot).toHaveLength(0);
      const imageSize = await targetPage.evaluate(async () => {
        const img = new Image();
        img.id = "stoplight-asset";
        const loaded = new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error("Static image failed to load."));
        });
        img.src = `/asset.png?nonce=${Date.now()}`;
        document.body.appendChild(img);
        await loaded;
        await img.decode();
        return { width: img.naturalWidth, height: img.naturalHeight };
      });

      expect(imageSize).toEqual({ width: 1, height: 1 });
      await server.waitForRequest((request) => request.path.startsWith("/asset.png"));
      expect(server.requestsSnapshot).toHaveLength(1);
      await expect(sidePanel.locator(".queue-item strong")).toHaveText("/api/static-control");
      await waitForText(sidePanel, "#paused-count", "1");
      await waitForText(sidePanel, "#status-pill", "attached");

      await continueUnchangedFromSidePanel(sidePanel);
      await server.waitForRequest((request) => request.path === "/api/static-control");
      await targetPage.evaluate(async () => {
        await (window as Window & {
          __stoplightStaticControlPromise?: Promise<string>;
        }).__stoplightStaticControlPromise;
      });
      await expect.poll(() => sidePanel.locator(".queue-item").count()).toBe(0);
      await waitForText(sidePanel, "#paused-count", "0");
    } finally {
      await harness.close();
    }
  });

  test("marks multipart form requests as inspect-only", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;

      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      await expect(sidePanel.locator("#tab-url")).toContainText(server.origin);
      server.reset();

      const expected = await targetPage.evaluate(async () => {
        const form = new FormData();
        form.append("alpha", "bravo");
        form.append("charlie", "delta");
        form.append("attachment", new Blob([new Uint8Array([0, 128, 255, 13, 10])], {
          type: "application/octet-stream",
        }), "sample.bin");

        // Capture the browser's actual boundary and binary file bytes before
        // sending the same Request, so unchanged means byte-for-byte unchanged.
        const request = new Request(new URL("/api/form", location.href), {
          method: "POST",
          body: form,
        });
        const bytes = Array.from(new Uint8Array(await request.clone().arrayBuffer()));
        const win = window as Window & {
          __stoplightMultipartPromise?: Promise<string>;
        };
        win.__stoplightMultipartPromise = fetch(request).then((response) => response.text());
        return { bytes, contentType: request.headers.get("content-type") };
      });

      await expect.poll(() => sidePanel.locator(".queue-item").count()).toBe(1);
      expect(server.requestsSnapshot).toHaveLength(0);

      await expect(sidePanel.locator("#body-hint")).toContainText("Multipart payloads are inspect-only in v1.");
      await expect(sidePanel.locator("#body-editor")).not.toBeEditable();
      // Headers stay editable when only the body is inspect-only.
      await expect(sidePanel.locator("#headers-editor")).toBeEditable();
      await expect(sidePanel.locator("#continue-edited-button")).toBeDisabled();
      await expect(sidePanel.locator("#continue-unchanged-button")).toBeEnabled();

      await continueUnchangedFromSidePanel(sidePanel);
      const captured = await server.waitForRequest((request) => request.path === "/api/form");
      expect(captured.headers["content-type"]).toBe(expected.contentType);
      expect(captured.bodyBytes).toEqual(expected.bytes);
      expect(server.requestsSnapshot).toHaveLength(1);
      await targetPage.evaluate(async () => {
        await (window as Window & {
          __stoplightMultipartPromise?: Promise<string>;
        }).__stoplightMultipartPromise;
      });
      await expect.poll(() => sidePanel.locator(".queue-item").count()).toBe(0);
      await waitForText(sidePanel, "#request-phase", "forwarded");
    } finally {
      await harness.close();
    }
  });

  for (const { label, contentType, bytes } of [
    {
      label: "non-UTF-8",
      contentType: "application/octet-stream",
      bytes: [0, 1, 127, 128, 192, 255, 13, 10, 0],
    },
    { label: "empty", contentType: "application/octet-stream", bytes: [] },
    {
      label: "PNG",
      contentType: "image/png",
      bytes: Array.from(Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgaPj/HwAEggJ/59habAAAAABJRU5ErkJggg==",
        "base64",
      )),
    },
  ]) {
    test(`keeps ${label} binary requests inspect-only and forwards unchanged bytes`, async ({}, testInfo) => {
      const harness = await launchStoplightHarness(testInfo);
      try {
        const { server, sidePanel, targetPage } = harness;
        await targetPage.bringToFront();
        await armCurrentTabFromSidePanel(sidePanel, server.origin);
        server.reset();

        await targetPage.evaluate(({ payload, mimeType }) => {
          const win = window as Window & {
            __stoplightBinaryPromise?: Promise<string>;
          };
          win.__stoplightBinaryPromise = fetch("/api/binary", {
            method: "POST",
            headers: { "content-type": mimeType },
            body: new Uint8Array(payload),
          }).then((response) => response.text());
        }, { payload: bytes, mimeType: contentType });

        await expect(sidePanel.locator(".queue-item strong")).toHaveText("/api/binary");
        expect(server.requestsSnapshot).toHaveLength(0);
        await waitForText(sidePanel, "#request-phase", "held");
        await expect(sidePanel.locator("#body-hint")).toContainText("Binary payloads are inspect-only in v1.");
        await expect(sidePanel.locator("#body-editor")).not.toBeEditable();
        // Headers stay editable when only the body is inspect-only.
        await expect(sidePanel.locator("#headers-editor")).toBeEditable();
        await expect(sidePanel.locator("#continue-edited-button")).toBeDisabled();
        await expect(sidePanel.locator("#continue-unchanged-button")).toBeEnabled();

        await continueUnchangedFromSidePanel(sidePanel);
        const captured = await server.waitForRequest((request) => request.path === "/api/binary");
        expect(captured.headers["content-type"]).toBe(contentType);
        expect(captured.bodyBytes).toEqual(bytes);
        expect(server.requestsSnapshot).toHaveLength(1);
        await targetPage.evaluate(async () => {
          await (window as Window & {
            __stoplightBinaryPromise?: Promise<string>;
          }).__stoplightBinaryPromise;
        });
        await expect.poll(() => sidePanel.locator(".queue-item").count()).toBe(0);
        await waitForText(sidePanel, "#request-phase", "forwarded");
      } finally {
        await harness.close();
      }
    });
  }
});
