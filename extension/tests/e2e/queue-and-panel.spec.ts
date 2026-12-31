import { expect, test, type Page, type Worker } from "@playwright/test";

import { PORT_NAME, PREFERENCES_STORAGE_KEY } from "../../src/shared/types";
import {
  armCurrentTabFromSidePanel,
  continueUnchangedFromSidePanel,
  dispatchClick,
  launchStoplightHarness,
  playAllFromSidePanel,
  readQueueLabels,
  setTextAreaValue,
  startFixtureRequest,
  waitForFixtureRequest,
  waitForQueueLength,
  waitForStatus,
  waitForText,
  type StoplightHarness,
} from "./support";

type AbortableWindow = Window & { __stoplightAbort?: Record<string, () => void> };

function extensionWorker(harness: StoplightHarness): Worker | undefined {
  return harness.context.serviceWorkers().find((candidate) =>
    candidate.url().startsWith(`chrome-extension://${harness.extensionId}/`));
}

function apiPaths(harness: StoplightHarness): string[] {
  return harness.server.requestsSnapshot.map((entry) => entry.path).filter((path) => path.startsWith("/api/"));
}

/** Starts a POST the page can cancel later with abortRequest(). */
async function startAbortableRequest(page: Page, pathname: string, transport: "fetch" | "xhr" = "fetch"): Promise<void> {
  await page.evaluate(({ pathname, transport }) => {
    const win = window as AbortableWindow;
    win.__stoplightAbort ??= {};
    if (transport === "xhr") {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", pathname);
      win.__stoplightAbort[pathname] = () => xhr.abort();
      xhr.send("cancelled later");
      return;
    }
    const controller = new AbortController();
    win.__stoplightAbort[pathname] = () => controller.abort();
    void fetch(pathname, { method: "POST", body: "cancelled later", signal: controller.signal }).catch(() => undefined);
  }, { pathname, transport });
}

async function abortRequest(page: Page, pathname: string): Promise<void> {
  await page.evaluate((pathname) => (window as AbortableWindow).__stoplightAbort![pathname](), pathname);
}

async function readSavedAllowlists(sidePanel: Page): Promise<Record<string, string[]>> {
  return sidePanel.evaluate(async (key) => {
    const stored = (await chrome.storage.local.get(key))[key] as
      | { allowlistsByOrigin?: Record<string, string[]> }
      | undefined;
    return stored?.allowlistsByOrigin ?? {};
  }, PREFERENCES_STORAGE_KEY);
}

async function saveAllowlist(sidePanel: Page, lines: string[]): Promise<void> {
  await setTextAreaValue(sidePanel, "#allowlist-input", lines.join("\n"));
  // A real click, so focus leaves the text box as it does for a user.
  await sidePanel.locator("#save-allowlist-button").click();
}

/** Stops the extension's service worker the way Chrome does after 30 idle seconds. */
async function stopExtensionWorker(harness: StoplightHarness): Promise<void> {
  const session = await harness.context.newCDPSession(harness.sidePanel);
  try {
    await session.send("ServiceWorker.enable");
    await session.send("ServiceWorker.stopAllWorkers");
  } finally {
    await session.detach().catch(() => undefined);
  }
}

/** Resolves once a running worker answers a new connection with its state. */
async function waitForWorkerToAnswer(sidePanel: Page): Promise<void> {
  await sidePanel.evaluate((portName) => new Promise<void>((resolve) => {
    const port = chrome.runtime.connect({ name: portName });
    port.onMessage.addListener((event: { type?: string }) => {
      if (event.type === "state") {
        port.disconnect();
        resolve();
      }
    });
  }), PORT_NAME);
}

test.describe("requests the page cancelled do not stay in the queue", () => {
  test("a request the page aborts leaves the queue by itself", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      server.reset();

      await startAbortableRequest(targetPage, "/api/aborted-fetch");
      await waitForQueueLength(sidePanel, 1);
      await startAbortableRequest(targetPage, "/api/aborted-xhr", "xhr");
      await waitForQueueLength(sidePanel, 2);
      const kept = await startFixtureRequest(targetPage, { url: "/api/kept", body: "keep me" });
      await expect.poll(() => readQueueLabels(sidePanel)).toEqual(["/api/aborted-fetch", "/api/aborted-xhr", "/api/kept"]);

      await abortRequest(targetPage, "/api/aborted-fetch");
      await expect.poll(() => readQueueLabels(sidePanel)).toEqual(["/api/aborted-xhr", "/api/kept"]);
      await abortRequest(targetPage, "/api/aborted-xhr");
      await expect.poll(() => readQueueLabels(sidePanel)).toEqual(["/api/kept"]);
      await expect(sidePanel.locator("#paused-count")).toHaveText("1");
      await expect(sidePanel.locator("#detail-title")).toHaveText("/api/kept");
      await expect(sidePanel.locator("#banner")).toBeHidden();
      await waitForStatus(sidePanel, "attached");
      await server.expectRequestCountToRemain(0);

      await continueUnchangedFromSidePanel(sidePanel);
      expect(await waitForFixtureRequest(targetPage, kept)).toMatchObject({ ok: true, status: 200 });
      expect(apiPaths(harness)).toEqual(["/api/kept"]);
      await waitForText(sidePanel, "#request-phase", "forwarded");

      // With nothing sent, an emptied queue goes back to waiting, not forwarded.
      await startAbortableRequest(targetPage, "/api/aborted-alone");
      await waitForQueueLength(sidePanel, 1);
      await abortRequest(targetPage, "/api/aborted-alone");
      await waitForQueueLength(sidePanel, 0);
      await waitForText(sidePanel, "#request-phase", "waiting");
      expect(apiPaths(harness)).toEqual(["/api/kept"]);
    } finally {
      await harness.close();
    }
  });

  test("requests that the page sends and aborts at once leave the queue by themselves", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      server.reset();

      await targetPage.evaluate(() => {
        const controller = new AbortController();
        for (let count = 0; count < 10; count += 1) {
          void fetch("/api/aborted-at-once", { method: "POST", body: "draft", signal: controller.signal }).catch(() => undefined);
        }
        controller.abort();
      });
      // The aborted requests reach the queue before this one, if they reach it at all.
      await startFixtureRequest(targetPage, { url: "/api/kept", body: "keep me" });
      await expect.poll(() => readQueueLabels(sidePanel)).toEqual(["/api/kept"]);
      expect(apiPaths(harness)).toEqual([]);
    } finally {
      await harness.close();
    }
  });

  test("held requests leave the queue when their page reloads or moves to another site", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      server.reset();

      await targetPage.evaluate(() => {
        void fetch("/api/before-reload-1", { method: "POST", body: "1" }).catch(() => undefined);
        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/api/before-reload-2");
        xhr.send("2");
      });
      await waitForQueueLength(sidePanel, 2);
      await targetPage.reload();
      await waitForQueueLength(sidePanel, 0);
      await waitForText(sidePanel, "#request-phase", "waiting");
      await waitForStatus(sidePanel, "attached");
      await expect(sidePanel.locator("#banner")).toBeHidden();
      expect(apiPaths(harness)).toEqual([]);

      // The session keeps working for the reloaded page.
      const afterReload = await startFixtureRequest(targetPage, { url: "/api/after-reload", body: "3" });
      await expect.poll(() => readQueueLabels(sidePanel)).toEqual(["/api/after-reload"]);
      await continueUnchangedFromSidePanel(sidePanel);
      expect(await waitForFixtureRequest(targetPage, afterReload)).toMatchObject({ ok: true, status: 200 });
      expect(apiPaths(harness)).toEqual(["/api/after-reload"]);

      // Chrome reports nothing for a held request when the tab moves to another
      // site, so this is the case that most needs the check.
      await targetPage.evaluate(() => {
        void fetch("/api/before-leaving", { method: "POST", body: "4" }).catch(() => undefined);
      });
      await expect.poll(() => readQueueLabels(sidePanel)).toEqual(["/api/before-leaving"]);
      await targetPage.goto(`http://localhost:${new URL(server.origin).port}/`);
      await waitForQueueLength(sidePanel, 0);
      await waitForStatus(sidePanel, "attached");
      await expect(sidePanel.locator("#banner")).toBeHidden();
      expect(apiPaths(harness)).toEqual(["/api/after-reload"]);
    } finally {
      await harness.close();
    }
  });

  test("a keepalive request that outlives its page stays held and can still be sent", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      server.reset();

      await targetPage.evaluate(() => {
        void fetch("/api/beacon", { method: "POST", body: "sent while leaving", keepalive: true }).catch(() => undefined);
      });
      await expect.poll(() => readQueueLabels(sidePanel)).toEqual(["/api/beacon"]);
      await targetPage.reload();
      // A request from the reloaded page shows the reload has been fully seen.
      const marker = await startFixtureRequest(targetPage, { url: "/api/after-reload", body: "marker" });
      await expect.poll(() => readQueueLabels(sidePanel)).toEqual(["/api/beacon", "/api/after-reload"]);
      await sidePanel.waitForTimeout(750);
      expect(await readQueueLabels(sidePanel)).toEqual(["/api/beacon", "/api/after-reload"]);
      expect(apiPaths(harness)).toEqual([]);

      await playAllFromSidePanel(sidePanel);
      expect(await waitForFixtureRequest(targetPage, marker)).toMatchObject({ ok: true, status: 200 });
      const beacon = await server.waitForRequest((entry) => entry.path === "/api/beacon");
      expect(beacon.body).toBe("sent while leaving");
      await waitForQueueLength(sidePanel, 0);
      await expect(sidePanel.locator("#banner")).toBeHidden();
    } finally {
      await harness.close();
    }
  });

  test("continuing a request the page already cancelled removes it with a plain message, and Play All carries on", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      server.reset();
      // A page can cancel a request a moment after Stoplight last checked it. To
      // hold that moment open, the check is made to answer "still held", exactly
      // as Chrome answers for a live request. Chrome's continue command is not touched.
      await extensionWorker(harness)!.evaluate(() => {
        const original = chrome.debugger.sendCommand.bind(chrome.debugger);
        chrome.debugger.sendCommand = ((...args: Parameters<typeof original>) => {
          if (args[1] === "Fetch.getResponseBody") {
            throw new Error(JSON.stringify({
              code: -32000,
              message: "Can only get response body on HeadersReceived pattern matched requests.",
            }));
          }
          return original(...args);
        }) as typeof chrome.debugger.sendCommand;
      });
      const banner = sidePanel.locator("#banner");

      await startAbortableRequest(targetPage, "/api/cancelled-alone");
      await expect.poll(() => readQueueLabels(sidePanel)).toEqual(["/api/cancelled-alone"]);
      await abortRequest(targetPage, "/api/cancelled-alone");
      await sidePanel.waitForTimeout(400);
      expect(await readQueueLabels(sidePanel)).toEqual(["/api/cancelled-alone"]);
      await continueUnchangedFromSidePanel(sidePanel);
      await expect(banner).toHaveText(
        "POST /api/cancelled-alone was cancelled by the page before it could be sent, for example by a reload. It was removed from the queue.",
      );
      await waitForQueueLength(sidePanel, 0);
      await waitForText(sidePanel, "#request-phase", "waiting");
      expect(apiPaths(harness)).toEqual([]);

      const first = await startFixtureRequest(targetPage, { url: "/api/first", body: "1" });
      await waitForQueueLength(sidePanel, 1);
      await startAbortableRequest(targetPage, "/api/cancelled-in-the-middle");
      await waitForQueueLength(sidePanel, 2);
      const third = await startFixtureRequest(targetPage, { url: "/api/third", body: "3" });
      await expect.poll(() => readQueueLabels(sidePanel)).toEqual(["/api/first", "/api/cancelled-in-the-middle", "/api/third"]);
      await abortRequest(targetPage, "/api/cancelled-in-the-middle");
      await sidePanel.waitForTimeout(400);
      expect(await readQueueLabels(sidePanel)).toHaveLength(3);

      await playAllFromSidePanel(sidePanel);
      await server.waitForRequestCount(2);
      expect(await waitForFixtureRequest(targetPage, first)).toMatchObject({ ok: true, status: 200 });
      expect(await waitForFixtureRequest(targetPage, third)).toMatchObject({ ok: true, status: 200 });
      expect(apiPaths(harness)).toEqual(["/api/first", "/api/third"]);
      await waitForQueueLength(sidePanel, 0);
      await expect(banner).toHaveText("1 held request had already been cancelled by the page and was removed from the queue.");
      await waitForText(sidePanel, "#request-phase", "forwarded");
      await waitForStatus(sidePanel, "attached");
    } finally {
      await harness.close();
    }
  });
});

test.describe("the panel does not act behind the user's back", () => {
  test("a double click on Continue does not send the next request", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      server.reset();
      for (const name of ["first", "second", "third", "fourth"]) {
        await startFixtureRequest(targetPage, { url: `/api/${name}`, body: name, key: name });
        await expect(sidePanel.locator(".queue-item").last().locator("strong")).toHaveText(`/api/${name}`);
      }
      await sidePanel.evaluate(() => {
        const stamps: number[] = [];
        (window as Window & { __stoplightClicks?: number[] }).__stoplightClicks = stamps;
        document.querySelector("#continue-unchanged-button")!.addEventListener("click", (event) => {
          if (event.isTrusted) stamps.push(performance.now());
        }, true);
      });
      const button = sidePanel.locator("#continue-unchanged-button");
      const title = sidePanel.locator("#detail-title");
      await expect(title).toHaveText("/api/first");

      // Two real clicks: the second lands after the panel has moved on to the
      // next request, as the second half of a human double click does.
      await button.click();
      await expect(title).toHaveText("/api/second");
      const box = await button.boundingBox();
      await sidePanel.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
      const stamps = await sidePanel.evaluate(() => (window as Window & { __stoplightClicks?: number[] }).__stoplightClicks!);
      expect(stamps).toHaveLength(2);
      expect(stamps[1] - stamps[0]).toBeLessThan(600);
      expect(await waitForFixtureRequest(targetPage, "first")).toMatchObject({ ok: true, status: 200 });
      await server.expectRequestCountToRemain(1, 500);
      expect(apiPaths(harness)).toEqual(["/api/first"]);
      expect(await readQueueLabels(sidePanel)).toEqual(["/api/second", "/api/third", "/api/fourth"]);
      await expect(sidePanel.locator("#banner")).toBeHidden();

      // The pause is short. A click after it is a decision and is honoured.
      await sidePanel.waitForTimeout(750);
      await button.click();
      expect(await waitForFixtureRequest(targetPage, "second")).toMatchObject({ ok: true, status: 200 });
      await expect(title).toHaveText("/api/third");

      // A fast double click, both clicks before the panel has moved on.
      await sidePanel.waitForTimeout(750);
      await button.dblclick();
      expect(await waitForFixtureRequest(targetPage, "third")).toMatchObject({ ok: true, status: 200 });
      await expect(title).toHaveText("/api/fourth");
      await server.expectRequestCountToRemain(3, 500);
      expect(apiPaths(harness)).toEqual(["/api/first", "/api/second", "/api/third"]);
      expect(await readQueueLabels(sidePanel)).toEqual(["/api/fourth"]);
      await expect(sidePanel.locator("#banner")).toBeHidden();
    } finally {
      await harness.close();
    }
  });

  test("the allowlist is saved under the site the armed tab has moved to", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      const otherOrigin = `http://localhost:${new URL(server.origin).port}`;
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);

      await targetPage.goto(`${otherOrigin}/`);
      await expect(sidePanel.locator("#arm-target-url")).toHaveText(`${otherOrigin}/`);
      await waitForStatus(sidePanel, "attached");
      await sidePanel.locator("#origin-settings > summary").click();
      await saveAllowlist(sidePanel, [otherOrigin, "https://api-b.example"]);
      await expect(sidePanel.locator("#allowlist-count")).toHaveText("2 origins");
      // Saved for the site the tab shows now, not for the site it was armed on.
      await expect.poll(() => readSavedAllowlists(sidePanel)).toEqual({
        [otherOrigin]: [otherOrigin, "https://api-b.example"],
      });
      await expect(sidePanel.locator("#allowlist-site")).toHaveText(`Saved for pages on ${otherOrigin}.`);
      await expect(sidePanel.locator("#banner")).toBeHidden();

      // The saved list is in force for the page the tab now shows.
      server.reset();
      const key = await startFixtureRequest(targetPage, { url: "/api/on-second-site", body: "held" });
      await expect.poll(() => readQueueLabels(sidePanel)).toEqual(["/api/on-second-site"]);
      await continueUnchangedFromSidePanel(sidePanel);
      expect(await waitForFixtureRequest(targetPage, key)).toMatchObject({ ok: true, status: 200 });
    } finally {
      await harness.close();
    }
  });

  test("after a detach the allowlist shown and saved belongs to the site on screen", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { context, server, sidePanel, targetPage } = harness;
      const otherOrigin = `http://localhost:${new URL(server.origin).port}`;
      const input = sidePanel.locator("#allowlist-input");
      const firstList = [server.origin, "https://api-a.example"];
      const secondList = [otherOrigin, "https://api-b.example"];
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      await sidePanel.locator("#origin-settings > summary").click();
      await saveAllowlist(sidePanel, firstList);
      await expect.poll(() => readSavedAllowlists(sidePanel)).toEqual({ [server.origin]: firstList });
      await sidePanel.locator("#detach-button").click();
      await waitForStatus(sidePanel, "detached");

      const otherPage = await context.newPage();
      await otherPage.goto(`${otherOrigin}/`);
      await otherPage.bringToFront();
      await expect(sidePanel.locator("#arm-target-url")).toHaveText(`${otherOrigin}/`);
      await saveAllowlist(sidePanel, secondList);
      await expect(sidePanel.locator("#allowlist-count")).toHaveText("2 origins");
      // The first site's saved list is untouched; the new list belongs to the site on screen.
      await expect.poll(() => readSavedAllowlists(sidePanel)).toEqual({
        [server.origin]: firstList,
        [otherOrigin]: secondList,
      });
      await expect(input).toHaveValue(secondList.join("\n"));
      await expect(sidePanel.locator("#allowlist-site")).toHaveText(`Saved for pages on ${otherOrigin}.`);

      // Back on the first site its own list is on screen again, and arming uses it.
      await targetPage.bringToFront();
      await expect(sidePanel.locator("#arm-target-url")).toHaveText(`${server.origin}/`);
      await expect(sidePanel.locator("#allowlist-site")).toHaveText(`Saved for pages on ${server.origin}.`);
      await expect(input).toHaveValue(firstList.join("\n"));
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      await expect(sidePanel.locator("#allowlist-count")).toHaveText("2 origins");
      await expect(input).toHaveValue(firstList.join("\n"));
    } finally {
      await harness.close();
    }
  });

  test("an unsaved allowlist draft is not carried over to another site", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { context, server, sidePanel, targetPage } = harness;
      const otherOrigin = `http://localhost:${new URL(server.origin).port}`;
      const input = sidePanel.locator("#allowlist-input");
      await targetPage.bringToFront();
      await expect(sidePanel.locator("#arm-target-url")).toHaveText(`${server.origin}/`);
      await sidePanel.locator("#origin-settings > summary").click();
      // Typed for the first site, cursor left in the box, never saved.
      await setTextAreaValue(sidePanel, "#allowlist-input", `${server.origin}\nhttps://draft-for-first-site.example`);
      await expect(input).toBeFocused();

      const otherPage = await context.newPage();
      await otherPage.goto(`${otherOrigin}/`);
      await otherPage.bringToFront();
      await expect(sidePanel.locator("#arm-target-url")).toHaveText(`${otherOrigin}/`);
      await expect(input).toHaveValue(otherOrigin);
      await expect(sidePanel.locator("#allowlist-site")).toHaveText(`Saved for pages on ${otherOrigin}.`);
      expect(await readSavedAllowlists(sidePanel)).toEqual({});

      // With no website tab on screen there is no site to save a list for.
      const blank = await context.newPage();
      await blank.goto("about:blank");
      await blank.bringToFront();
      await expect(sidePanel.locator("#arm-target-status")).toHaveText("unsupported");
      await expect(sidePanel.locator("#allowlist-site")).toHaveText("Open a website tab to save a list for its site.");
      await saveAllowlist(sidePanel, ["https://typed-with-no-site.example"]);
      await expect(sidePanel.locator("#banner")).toHaveText(
        "Allowlist not saved. Open the website tab this list is for, then save again.",
      );
      expect(await readSavedAllowlists(sidePanel)).toEqual({});
    } finally {
      await harness.close();
    }
  });

  test("allowlist lines that are not origins are named and nothing is saved", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      const banner = sidePanel.locator("#banner");
      const input = sidePanel.locator("#allowlist-input");
      await targetPage.bringToFront();
      await expect(sidePanel.locator("#arm-target-status")).toHaveText("ready");
      await sidePanel.locator("#origin-settings > summary").click();

      const typed = [server.origin, "api.example.com", "https://ok.example/some/path", "ftp://files.example"].join("\n");
      await saveAllowlist(sidePanel, typed.split("\n"));
      await expect(banner).toHaveText(
        "Allowlist not saved. “api.example.com”, “ftp://files.example” are not valid origins. Enter each origin in full, such as https://api.example.com.",
      );
      expect(await readSavedAllowlists(sidePanel)).toEqual({});
      await expect(sidePanel.locator("#allowlist-count")).toHaveText("1 origin");
      await expect(sidePanel.locator("#allowlist-site")).toHaveText(`Saved for pages on ${server.origin}.`);
      // What was typed is still there to correct, even after the panel refreshes.
      await sidePanel.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(input).toBeFocused();
      await expect(input).toHaveValue(typed);
      await expect(banner).toBeVisible();

      const corrected = [server.origin, "https://api.example.com", "https://ok.example"];
      await saveAllowlist(sidePanel, [server.origin, "https://api.example.com", "https://ok.example/some/path"]);
      await expect.poll(() => readSavedAllowlists(sidePanel)).toEqual({ [server.origin]: corrected });
      await expect(banner).toBeHidden();
      await expect(input).toHaveValue(corrected.join("\n"));
      await expect(sidePanel.locator("#allowlist-count")).toHaveText("3 origins");

      // A list saved before arming is the one the session then uses.
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      await expect(sidePanel.locator("#allowlist-count")).toHaveText("3 origins");
    } finally {
      await harness.close();
    }
  });

  test("an allowlist that cannot be saved is reported and changes nothing", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      const banner = sidePanel.locator("#banner");
      const input = sidePanel.locator("#allowlist-input");
      const count = sidePanel.locator("#allowlist-count");
      const wanted = [server.origin, "https://api.example.com"];
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      // Fill the extension's storage, so Chrome itself refuses the save.
      await sidePanel.evaluate(() => chrome.storage.local.set({ filler: "x".repeat(chrome.storage.local.QUOTA_BYTES - 50) }));

      await saveAllowlist(sidePanel, wanted);
      await expect(banner).toHaveText(/^Could not save the allowlist: .*quota.*\. The list has not changed\.$/);
      await expect(input).toHaveValue(server.origin);
      await expect(count).toHaveText("1 origin");
      expect(await readSavedAllowlists(sidePanel)).toEqual({});

      // The next session starts with the list on screen, not with the one that was not saved.
      await sidePanel.locator("#detach-button").click();
      await waitForStatus(sidePanel, "detached");
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      await expect(count).toHaveText("1 origin");

      await sidePanel.evaluate(() => chrome.storage.local.remove("filler"));
      await saveAllowlist(sidePanel, wanted);
      await expect.poll(() => readSavedAllowlists(sidePanel)).toEqual({ [server.origin]: wanted });
      await expect(count).toHaveText("2 origins");
      await expect(input).toHaveValue(wanted.join("\n"));
      await expect(banner).toBeHidden();
    } finally {
      await harness.close();
    }
  });

  test("an error stays on screen until the user acts, whatever else updates", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      const banner = sidePanel.locator("#banner");
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      server.reset();

      const first = await startFixtureRequest(targetPage, { url: "/api/first", body: "1" });
      await expect.poll(() => readQueueLabels(sidePanel)).toEqual(["/api/first"]);
      await setTextAreaValue(sidePanel, "#headers-editor", "this line is not a header");
      await dispatchClick(sidePanel, "#continue-edited-button");
      const message = "Each header must use name: value on its own line.";
      await expect(banner).toHaveText(message);
      await server.expectRequestCountToRemain(0);

      // New traffic and a panel refresh both update the panel's state.
      await startFixtureRequest(targetPage, { url: "/api/second", body: "2" });
      await expect.poll(() => readQueueLabels(sidePanel)).toEqual(["/api/first", "/api/second"]);
      await sidePanel.evaluate(() => window.dispatchEvent(new Event("focus")));
      await sidePanel.waitForTimeout(400);
      await expect(banner).toBeVisible();
      await expect(banner).toHaveText(message);

      // The user's next action clears it.
      await continueUnchangedFromSidePanel(sidePanel);
      expect(await waitForFixtureRequest(targetPage, first)).toMatchObject({ ok: true, status: 200 });
      await expect(banner).toBeHidden();
    } finally {
      await harness.close();
    }
  });

  test("an idle panel shows no session block", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await waitForStatus(sidePanel, "idle");
      await expect(sidePanel.locator("#arm-target-status")).toHaveText("ready");
      await expect(sidePanel.locator("#arm-target-title")).toHaveText("Stoplight Test");
      await expect(sidePanel.locator("#session-context")).toBeHidden();
      const stored = await sidePanel.evaluate(async () =>
        (await chrome.storage.session.get("stoplight.sessionState"))["stoplight.sessionState"] as Record<string, unknown>);
      // The Rust core now writes "no value" as null, as the panel's types say.
      expect(stored).toMatchObject({ tabId: null, tabUrl: null, tabTitle: null, lastError: null });
    } finally {
      await harness.close();
    }
  });
});

test.describe("the panel survives Chrome stopping the idle worker", () => {
  test("an idle panel reconnects without flashing a lost-contact alert", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await waitForStatus(sidePanel, "idle");
      await expect(sidePanel.locator("#arm-target-status")).toHaveText("ready");
      await sidePanel.evaluate((portName) => {
        const win = window as Window & { __stoplightBanners?: string[]; __stoplightDisconnects?: number };
        const banner = document.querySelector("#banner")!;
        win.__stoplightBanners = [];
        win.__stoplightDisconnects = 0;
        new MutationObserver(() => {
          if (!banner.classList.contains("hidden") && banner.textContent) win.__stoplightBanners!.push(banner.textContent);
        }).observe(banner, { attributes: true, childList: true, characterData: true, subtree: true });
        // A second connection that only reports when the worker goes away.
        chrome.runtime.connect({ name: portName }).onDisconnect.addListener(() => {
          win.__stoplightDisconnects! += 1;
        });
      }, PORT_NAME);

      await stopExtensionWorker(harness);
      await expect.poll(() => sidePanel.evaluate(() =>
        (window as Window & { __stoplightDisconnects?: number }).__stoplightDisconnects)).toBe(1);
      await waitForWorkerToAnswer(sidePanel);
      await sidePanel.waitForTimeout(1_000);

      const seen = () => sidePanel.evaluate(() => (window as Window & { __stoplightBanners?: string[] }).__stoplightBanners);
      expect(await seen()).toEqual([]);
      await expect(sidePanel.locator("#banner")).toBeHidden();
      await waitForStatus(sidePanel, "idle");
      await expect(sidePanel.locator("#arm-target-status")).toHaveText("ready");
      // The panel's own connection is live again: its Arm button works.
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      expect(await seen()).toEqual([]);
    } finally {
      await harness.close();
    }
  });

  test("a click made while the worker restarts is not lost", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await waitForStatus(sidePanel, "idle");
      await expect(sidePanel.locator("#arm-target-status")).toHaveText("ready");
      await expect(sidePanel.locator("#arm-button")).toBeEnabled();
      await sidePanel.evaluate((portName) => {
        // Press Arm at the very moment the worker goes away.
        chrome.runtime.connect({ name: portName }).onDisconnect.addListener(() => {
          document.querySelector<HTMLButtonElement>("#arm-button")!.click();
          (window as Window & { __stoplightPressedArm?: boolean }).__stoplightPressedArm = true;
        });
      }, PORT_NAME);

      await stopExtensionWorker(harness);
      await expect.poll(() => sidePanel.evaluate(() =>
        (window as Window & { __stoplightPressedArm?: boolean }).__stoplightPressedArm)).toBe(true);
      await waitForStatus(sidePanel, "attached", 10_000);
      await expect(sidePanel.locator("#tab-url")).toContainText(server.origin);
      await expect(sidePanel.locator("#banner")).toBeHidden();

      const key = await startFixtureRequest(targetPage, { url: "/api/after-restart", body: "held" });
      await expect.poll(() => readQueueLabels(sidePanel)).toEqual(["/api/after-restart"]);
      await continueUnchangedFromSidePanel(sidePanel);
      expect(await waitForFixtureRequest(targetPage, key)).toMatchObject({ ok: true, status: 200 });
    } finally {
      await harness.close();
    }
  });
});
