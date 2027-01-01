import { expect, test } from "@playwright/test";

import {
  continueEditedFromSidePanel,
  dispatchClick,
  launchStoplightHarness,
  playAllFromSidePanel,
  setTextAreaValue,
  waitForQueueLength,
  waitForStatus,
  waitForText,
} from "./support";

// Requests Chrome does not hand to the tab's own Fetch domain: those from a frame
// on another site, which runs in its own process, and those a service worker answers.
test.describe("requests outside the top frame's own network path", () => {
  test("a request from a cross-site frame is held and sent as edited", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { targetPage, sidePanel, server } = harness;
      // 127.0.0.1 and localhost are different sites, so Chrome isolates the frame.
      const frameOrigin = server.origin.replace("127.0.0.1", "localhost");
      await targetPage.goto(server.url(`/frame-host.html?src=${encodeURIComponent(`${frameOrigin}/`)}`));
      const frame = targetPage.frames().find((candidate) => candidate.url().startsWith(frameOrigin));
      expect(frame).toBeTruthy();
      await arm(targetPage, sidePanel);
      await setTextAreaValue(sidePanel, "#allowlist-input", `${server.origin}\n${frameOrigin}`);
      await sidePanel.locator("#save-allowlist-button").click();
      await waitForText(sidePanel, "#allowlist-count", "2 origins");

      server.reset();
      await frame!.evaluate(() => {
        (window as Window & { held?: Promise<number> }).held = fetch("/api/from-cross-site-frame", {
          method: "POST", headers: { "content-type": "text/plain" }, body: "original",
        }).then((response) => response.status);
      });
      await expect(sidePanel.locator(".queue-item strong")).toHaveText("/api/from-cross-site-frame");
      await server.expectRequestCountToRemain(0);

      await continueEditedFromSidePanel(sidePanel, { bodyText: "edited in the frame" });
      expect(await frame!.evaluate(() => (window as Window & { held?: Promise<number> }).held)).toBe(200);
      const delivered = await server.waitForRequest((request) => request.path === "/api/from-cross-site-frame");
      expect(delivered.body).toBe("edited in the frame");

      // Removing the frame cancels what it was waiting on. Nothing is left to release.
      await frame!.evaluate(() => { void fetch("/api/abandoned", { method: "POST", body: "x" }).catch(() => undefined); });
      await waitForQueueLength(sidePanel, 1);
      await targetPage.evaluate(() => document.querySelector("#child")?.remove());
      await waitForQueueLength(sidePanel, 0);
      await expect(sidePanel.locator("#interception-notice")).toBeHidden();
    } finally {
      await harness.close();
    }
  });

  test("a request on a page with a service worker is held, and the worker is back in charge after Detach", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { targetPage, sidePanel, server } = harness;
      await targetPage.goto(server.url("/service-worker-page.html"));
      await targetPage.evaluate(() => (window as Window & { serviceWorkerReady?: Promise<boolean> }).serviceWorkerReady);
      await arm(targetPage, sidePanel);
      await expect(sidePanel.locator("#service-worker-hint")).toBeVisible();

      server.reset();
      const status = targetPage.evaluate(() => fetch("/api/on-worker-page", { method: "POST", body: "x" }).then((response) => response.status));
      await expect(sidePanel.locator(".queue-item strong")).toHaveText("/api/on-worker-page");
      await server.expectRequestCountToRemain(0);
      await playAllFromSidePanel(sidePanel);
      expect(await status).toBe(200);
      // While armed the request goes straight to the network, past the worker.
      expect((await server.waitForRequest((request) => request.path === "/api/on-worker-page")).headers["x-via-service-worker"]).toBeUndefined();
      await expect(sidePanel.locator("#interception-notice")).toBeHidden();

      await dispatchClick(sidePanel, "#detach-button");
      await waitForStatus(sidePanel, "detached");
      await expect(sidePanel.locator("#service-worker-hint")).toBeHidden();
      await targetPage.evaluate(() => fetch("/api/after-detach", { method: "POST", body: "x" }).then((response) => response.status));
      expect((await server.waitForRequest((request) => request.path === "/api/after-detach")).headers["x-via-service-worker"]).toBe("1");
    } finally {
      await harness.close();
    }
  });

  test("a page that reloads itself until its service worker controls it gets the worker back, until the next Arm", async ({}, testInfo) => {
    test.fail(true, "The repair is off in this commit, so the page reloads itself without end.");
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { targetPage, sidePanel, server } = harness;
      await targetPage.goto(server.url("/service-worker-page.html"));
      await targetPage.evaluate(() => (window as Window & { serviceWorkerReady?: Promise<boolean> }).serviceWorkerReady);
      // From its next load on, the page follows the rule of Mock Service Worker: reload when
      // the worker is registered but does not control the page.
      await targetPage.addInitScript(() => addEventListener("DOMContentLoaded", async () => {
        const registrations = await navigator.serviceWorker.getRegistrations();
        if (registrations.length && !navigator.serviceWorker.controller) location.reload();
      }));
      await arm(targetPage, sidePanel);

      server.reset();
      await targetPage.reload({ waitUntil: "commit" });
      await expect(sidePanel.locator("#interception-notice")).toContainText("kept reloading", { timeout: 15_000 }).catch(async (error: Error) => {
        const pageLoads = () => server.requestsSnapshot.filter((request) => request.path === "/service-worker-page.html").length;
        const before = pageLoads();
        await sidePanel.waitForTimeout(1_000);
        console.log(`Without the repair: ${before} page loads in 15 seconds, ${pageLoads() - before} more in the next one. ${error.message}`);
        await dispatchClick(sidePanel, "#detach-button");
        await waitForStatus(sidePanel, "detached");
        throw error;
      });
      await expect(sidePanel.locator("#service-worker-hint")).toBeHidden();

      // The worker controls the page again, and the page stands still while the tab stays armed.
      await expect.poll(() => targetPage.evaluate(() => navigator.serviceWorker.controller !== null).catch(() => false)).toBe(true);
      const countLoads = () => server.requestsSnapshot.filter((request) => request.path === "/service-worker-page.html").length;
      const loads = countLoads();
      expect(loads).toBeGreaterThan(5);
      await sidePanel.waitForTimeout(1_000);
      expect(countLoads()).toBe(loads);
      await waitForStatus(sidePanel, "attached");

      // Armed again and not reloaded, the page's requests go past the worker and are held.
      await dispatchClick(sidePanel, "#detach-button");
      await waitForStatus(sidePanel, "detached");
      await arm(targetPage, sidePanel);
      await expect(sidePanel.locator("#service-worker-hint")).toBeVisible();
      await expect(sidePanel.locator("#interception-notice")).toBeHidden();
      const status = targetPage.evaluate(() => fetch("/api/armed-again", { method: "POST", body: "x" }).then((response) => response.status));
      await expect(sidePanel.locator(".queue-item strong")).toHaveText("/api/armed-again");
      await playAllFromSidePanel(sidePanel);
      expect(await status).toBe(200);
    } finally {
      await harness.close();
    }
  });
});

async function arm(targetPage: import("@playwright/test").Page, sidePanel: import("@playwright/test").Page): Promise<void> {
  await targetPage.bringToFront();
  await sidePanel.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(sidePanel.locator("#arm-target-url")).toHaveText(targetPage.url());
  await dispatchClick(sidePanel, "#arm-button");
  await waitForStatus(sidePanel, "attached");
}
