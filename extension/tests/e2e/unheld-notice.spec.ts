import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

import {
  armCurrentTabFromSidePanel,
  launchStoplightHarness,
  playAllFromSidePanel,
  setTextAreaValue,
  startFixtureRequest,
  waitForText,
  type StoplightHarness,
} from "./support";

test.describe("the notice about requests sent without being held", () => {
  for (const keepalive of [false, true]) {
    test(`a call ${keepalive ? "with keepalive " : ""}that another extension redirects is held at its new address and not reported`, async ({}, testInfo) => {
      const harness = await launchStoplightHarness(testInfo, { installViaCdp: true });
      try {
        const { sidePanel, targetPage, server } = harness;
        await addExtensionWithNetworkRules(harness, testInfo.outputPath("network-rules"));
        await armCurrentTabFromSidePanel(sidePanel, server.origin);

        const status = targetPage.evaluate((keepalive) => fetch("/api/old", { method: "POST", body: "x", keepalive })
          .then((response) => response.status), keepalive);
        await expect(sidePanel.locator(".queue-item strong")).toHaveText("/api/new");
        await server.expectRequestCountToRemain(0);
        await expect(sidePanel.locator("#interception-notice")).toBeHidden();

        await playAllFromSidePanel(sidePanel);
        expect(await status).toBe(200);
        expect(server.requestsSnapshot.map((request) => request.path)).toEqual(["/api/new"]);
        await expect(sidePanel.locator("#interception-notice")).toBeHidden();
      } finally {
        await harness.close();
      }
    });
  }

  test("a write that leaves without being held is reported although the page gets no answer", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { context, extensionId, sidePanel, targetPage, server } = harness;
      const otherOrigin = await armWithSecondOrigin(harness);
      // Switches holding off behind the panel's back, so that the write really leaves.
      const worker = context.serviceWorkers().find((candidate) => candidate.url().includes(extensionId));
      await worker!.evaluate(async (pageUrl) => {
        const target = (await chrome.debugger.getTargets()).find((candidate) => candidate.url === pageUrl);
        await chrome.debugger.sendCommand({ tabId: target!.tabId }, "Fetch.disable");
      }, targetPage.url());

      expect(await callWithCredentials(targetPage, `${otherOrigin}/api/unheld`)).toBe("failed");
      expect(server.requestsSnapshot.map((request) => request.path)).toEqual(["/api/unheld"]);
      await expect(sidePanel.locator("#interception-notice")).toContainText(
        "1 request that Stoplight would hold was sent without being held. Last: POST /api/unheld.",
      );
    } finally {
      await harness.close();
    }
  });

  test("calls that fail before they leave are not reported", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo, { installViaCdp: true });
    try {
      const { sidePanel, targetPage, server } = harness;
      await addExtensionWithNetworkRules(harness, testInfo.outputPath("network-rules"));
      const otherOrigin = await armWithSecondOrigin(harness);

      // Only the preflight is held and sent. Chrome refuses its answer.
      const refused = callWithCredentials(targetPage, `${otherOrigin}/api/refused`, { "x-test": "1" });
      await expect(sidePanel.locator(".queue-item strong")).toHaveText("/api/refused");
      await playAllFromSidePanel(sidePanel);
      expect(await refused).toBe("failed");
      expect(await callWithCredentials(targetPage, "/api/blocked")).toBe("failed");

      // Once the next call is in the queue, Stoplight has seen both failures.
      await startFixtureRequest(targetPage, { url: "/api/next", body: "x" });
      await expect(sidePanel.locator(".queue-item strong")).toHaveText("/api/next");
      expect(server.requestsSnapshot).toEqual([]);
      await expect(sidePanel.locator("#interception-notice")).toBeHidden();
    } finally {
      await harness.close();
    }
  });
});

/** Installs a second extension that redirects /api/old to /api/new and blocks /api/blocked. */
async function addExtensionWithNetworkRules({ context, targetPage, server }: StoplightHarness, folder: string): Promise<void> {
  const rule = (id: number, urlFilter: string, action: object) => ({ id, action, condition: { urlFilter } });
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "manifest.json"), JSON.stringify({
    manifest_version: 3, name: "Network rules", version: "1",
    permissions: ["declarativeNetRequest"], host_permissions: ["http://127.0.0.1/*"],
    declarative_net_request: { rule_resources: [{ id: "rules", enabled: true, path: "rules.json" }] },
  }));
  fs.writeFileSync(path.join(folder, "rules.json"), JSON.stringify([
    rule(1, "/api/old", { type: "redirect", redirect: { transform: { path: "/api/new" } } }),
    rule(2, "/api/blocked", { type: "block" }),
  ]));
  const cdp = await context.browser()!.newBrowserCDPSession();
  await cdp.send("Extensions.loadUnpacked", { path: folder });
  await cdp.detach();
  await expect.poll(() => callWithCredentials(targetPage, "/api/blocked")).toBe("failed");
  server.reset();
}

/** Arms the tab and allowlists localhost beside 127.0.0.1. To Chrome that is another origin. */
async function armWithSecondOrigin({ sidePanel, server }: StoplightHarness): Promise<string> {
  const otherOrigin = server.origin.replace("127.0.0.1", "localhost");
  await armCurrentTabFromSidePanel(sidePanel, server.origin);
  await setTextAreaValue(sidePanel, "#allowlist-input", `${server.origin}\n${otherOrigin}`);
  await sidePanel.locator("#save-allowlist-button").click();
  await waitForText(sidePanel, "#allowlist-count", "2 origins");
  return otherOrigin;
}

/** The test server allows every origin, but not with credentials, so Chrome keeps its answer from another origin's page. */
function callWithCredentials(page: Page, url: string, headers: Record<string, string> = {}): Promise<"answered" | "failed"> {
  return page.evaluate(({ url, headers }) => fetch(url, { method: "POST", credentials: "include", headers, body: "x" })
    .then(() => "answered" as const, () => "failed" as const), { url, headers });
}
