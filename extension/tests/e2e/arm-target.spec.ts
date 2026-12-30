import { expect, test } from "@playwright/test";

import {
  continueUnchangedFromSidePanel,
  dispatchClick,
  holdReadsFromSidePanel,
  launchStoplightHarness,
  startFixtureRequest,
  waitForFixtureRequest,
  waitForStatus,
} from "./support";

// Stoplight asks Chrome for "debugger", "sidePanel" and "storage" only. These tests
// cover what that leaves it to work out about the tab it is asked to arm.
test.describe("arming a tab without the tabs or activeTab permission", () => {
  test("a page opened from a text-fragment link can be armed", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { targetPage, sidePanel, server } = harness;
      await holdReadsFromSidePanel(sidePanel);
      const url = server.url("/#:~:text=Stoplight");
      await targetPage.goto(url);
      await targetPage.bringToFront();
      // The page itself cannot see the text directive, which is why asking it was wrong.
      expect(await targetPage.evaluate(() => location.href)).toBe(server.url("/"));
      await sidePanel.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(sidePanel.locator("#arm-target-url")).toHaveText(url);

      await dispatchClick(sidePanel, "#arm-button");
      await waitForStatus(sidePanel, "attached");
      await expect(sidePanel.locator("#banner")).not.toContainText("Arm target changed");
      await expect(sidePanel.locator("#tab-url")).toHaveText(url);

      server.reset();
      const held = await startFixtureRequest(targetPage, { url: "/api/from-text-fragment-page", method: "GET" });
      await expect(sidePanel.locator(".queue-item strong")).toHaveText("/api/from-text-fragment-page");
      await server.expectRequestCountToRemain(0);
      await continueUnchangedFromSidePanel(sidePanel);
      expect((await waitForFixtureRequest(targetPage, held)).ok).toBe(true);
    } finally {
      await harness.close();
    }
  });

  test("a page whose address carries a user name and password can be armed, and the password is never shown or kept", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { targetPage, sidePanel, server } = harness;
      await holdReadsFromSidePanel(sidePanel);
      const plainUrl = server.url("/?report=7");
      await targetPage.goto(plainUrl.replace("://", "://alice:hunter2secret@"));
      await targetPage.bringToFront();
      await sidePanel.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(sidePanel.locator("#arm-target-url")).toHaveText(plainUrl);

      await dispatchClick(sidePanel, "#arm-button");
      await waitForStatus(sidePanel, "attached");
      await expect(sidePanel.locator("#tab-url")).toHaveText(plainUrl);

      server.reset();
      const held = await startFixtureRequest(targetPage, { url: server.url("/api/from-credentials-page"), method: "GET" });
      await expect(sidePanel.locator(".queue-item strong")).toHaveText("/api/from-credentials-page");
      await expect(sidePanel.locator("body")).not.toContainText("hunter2secret");
      const stored = await sidePanel.evaluate(async () => JSON.stringify([
        await chrome.storage.session.get(null),
        await chrome.storage.local.get(null),
      ]));
      expect(stored).toContain('"holdingRequests":true');
      // The held request itself stays in memory only.
      expect(stored).not.toContain("/api/from-credentials-page");
      expect(stored).not.toContain("hunter2secret");
      await continueUnchangedFromSidePanel(sidePanel);
      expect((await waitForFixtureRequest(targetPage, held)).ok).toBe(true);
    } finally {
      await harness.close();
    }
  });

  test("Arm shows the session while the page has an alert open, and attaches once it is closed", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { targetPage, sidePanel, server } = harness;
      await holdReadsFromSidePanel(sidePanel);
      await expect(sidePanel.locator("#arm-target-url")).toHaveText(targetPage.url());
      // A listener that neither accepts nor dismisses keeps the alert on screen.
      const opened = targetPage.waitForEvent("dialog");
      await targetPage.evaluate(() => { setTimeout(() => alert("Session expired"), 0); });
      const dialog = await opened;

      await dispatchClick(sidePanel, "#arm-button");
      // The page answers nothing while the alert is open, so Stoplight must not ask it.
      await waitForStatus(sidePanel, "arming");
      await expect(sidePanel.locator("#tab-url")).toHaveText(targetPage.url());

      await dialog.dismiss();
      await waitForStatus(sidePanel, "attached");
      server.reset();
      const held = await startFixtureRequest(targetPage, { url: "/api/after-alert", method: "GET" });
      await expect(sidePanel.locator(".queue-item strong")).toHaveText("/api/after-alert");
      await server.expectRequestCountToRemain(0);
      await continueUnchangedFromSidePanel(sidePanel);
      expect((await waitForFixtureRequest(targetPage, held)).ok).toBe(true);
    } finally {
      await harness.close();
    }
  });

  test("the arm target follows the address and title the page sets itself", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { targetPage, sidePanel, server } = harness;
      await expect(sidePanel.locator("#arm-target-url")).toHaveText(targetPage.url());

      await targetPage.evaluate(() => {
        document.title = "Order 42";
        history.pushState({}, "", "/orders/42?tab=items");
      });
      await expect(sidePanel.locator("#arm-target-url")).toHaveText(server.url("/orders/42?tab=items"));
      await expect(sidePanel.locator("#arm-target-title")).toContainText("Order 42");

      await targetPage.goto(server.url("/?after=navigation"));
      await expect(sidePanel.locator("#arm-target-url")).toHaveText(server.url("/?after=navigation"));
      await expect(sidePanel.locator("#arm-target-title")).toContainText("Stoplight Test");

      await dispatchClick(sidePanel, "#arm-button");
      await waitForStatus(sidePanel, "attached");
      await expect(sidePanel.locator("#tab-url")).toHaveText(server.url("/?after=navigation"));
    } finally {
      await harness.close();
    }
  });
});
