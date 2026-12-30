import { expect, test, type Locator } from "@playwright/test";

import {
  armCurrentTabFromSidePanel,
  continueEditedFromSidePanel,
  launchStoplightHarness,
  setTextAreaValue,
  startFixtureRequest,
  waitForStatus,
} from "./support";

const FIRST = {
  url: "/api/first",
  headers: { "content-type": "text/plain", "x-first": "one" },
  body: "first line one\nfirst line two\nfirst line three",
};
const SECOND = { url: "/api/second", body: "second line one\nsecond line two" };

const UNDO = "ControlOrMeta+z";
const REDO = "ControlOrMeta+Shift+z";

async function replaceWholeText(field: Locator): Promise<void> {
  await field.press("ControlOrMeta+a");
  await field.page().keyboard.insertText("changed text");
}

/** Takes out the x-first line together with its line break. */
async function deleteHeaderLine(field: Locator): Promise<void> {
  await field.evaluate((element: HTMLTextAreaElement) => {
    const line = "\nx-first: one";
    const start = element.value.indexOf(line);
    element.setSelectionRange(start, start + line.length);
  });
  await field.press("Delete");
}

for (const { name, selector, change } of [
  { name: "body", selector: "#body-editor", change: replaceWholeText },
  { name: "headers", selector: "#headers-editor", change: deleteHeaderLine },
]) {
  test(`each request has its own ${name} field while others are sent`, async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      const secondSite = `http://localhost:${new URL(server.origin).port}`;
      const rows = sidePanel.locator(".queue-item");
      const field = sidePanel.locator(selector);
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      await setTextAreaValue(sidePanel, "#allowlist-input", `${server.origin}\n${secondSite}`);
      await sidePanel.locator("#save-allowlist-button").click();
      await expect(sidePanel.locator("#allowlist-count")).toHaveText("2 origins");
      await startFixtureRequest(targetPage, FIRST);
      await expect(rows).toHaveCount(1);
      await startFixtureRequest(targetPage, { ...SECOND, url: `${secondSite}${SECOND.url}` });
      await expect(rows).toHaveCount(2);
      await sidePanel.locator("#header-settings > summary").click();
      await rows.nth(1).click();
      const secondText = await field.inputValue();
      await rows.nth(0).click();
      const firstText = await field.inputValue();

      // The field stays while its request is on screen, and the draft stays with the request.
      await change(field);
      await expect(field).not.toHaveValue(firstText);
      const draft = await field.inputValue();
      await field.evaluate((element) => { element.style.height = "200px"; });
      await sidePanel.keyboard.press(UNDO);
      await expect(field).toHaveValue(firstText);
      await sidePanel.keyboard.press(REDO);
      await expect(field).toHaveValue(draft);
      await rows.nth(1).click();
      await expect(field).toHaveValue(secondText);
      await expect(field).toHaveCSS("height", "200px");
      await sidePanel.keyboard.press(UNDO);
      await expect(field).toHaveValue(secondText);
      await rows.nth(0).click();
      await expect(field).toHaveValue(draft);

      await sidePanel.locator("#continue-edited-button").click();
      await expect(rows).toHaveCount(1);
      await expect(field).toHaveValue(secondText);
      for (const key of [UNDO, UNDO, UNDO, REDO]) {
        await sidePanel.keyboard.press(key);
        await expect(field).toHaveValue(secondText);
      }
      await expect(rows).not.toContainText("Edited");
      await continueEditedFromSidePanel(sidePanel);
      const received = await server.waitForRequest((entry) => entry.path === SECOND.url);
      expect(received.body).toBe(SECOND.body);
      expect(received.headers).not.toHaveProperty("x-first");
    } finally {
      await harness.close();
    }
  });

  test(`each request has its own ${name} field after a detach`, async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { context, server, sidePanel, targetPage } = harness;
      const secondSite = `http://localhost:${new URL(server.origin).port}`;
      const rows = sidePanel.locator(".queue-item");
      const field = sidePanel.locator(selector);
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      await startFixtureRequest(targetPage, FIRST);
      await expect(rows).toHaveCount(1);
      await sidePanel.locator("#header-settings > summary").click();
      const firstText = await field.inputValue();
      await change(field);
      await expect(field).not.toHaveValue(firstText);
      await sidePanel.locator("#detach-button").click();
      await waitForStatus(sidePanel, "detached");

      const secondPage = await context.newPage();
      await secondPage.goto(`${secondSite}/`);
      await secondPage.bringToFront();
      await expect(sidePanel.locator("#arm-target-url")).toHaveText(`${secondSite}/`);
      await armCurrentTabFromSidePanel(sidePanel, secondSite);
      await startFixtureRequest(secondPage, SECOND);
      await expect(rows).toHaveCount(1);
      const secondText = await field.inputValue();
      await sidePanel.keyboard.press(UNDO);
      await expect(field).toHaveValue(secondText);
    } finally {
      await harness.close();
    }
  });
}

test("the cursor enters the next request's body field only when the user moves it there", async ({}, testInfo) => {
  const harness = await launchStoplightHarness(testInfo);
  try {
    const { server, sidePanel, targetPage } = harness;
    const rows = sidePanel.locator(".queue-item");
    const field = sidePanel.locator("#body-editor");
    await armCurrentTabFromSidePanel(sidePanel, server.origin);
    await targetPage.evaluate(({ url, body }) => {
      const controller = new AbortController();
      window.addEventListener("cancel-first", () => controller.abort());
      void fetch(url, { method: "POST", body, signal: controller.signal }).catch(() => undefined);
    }, FIRST);
    await expect(rows).toHaveCount(1);
    await field.click();
    await startFixtureRequest(targetPage, SECOND);
    await expect(rows).toHaveCount(2);
    await expect(field).toBeFocused();

    // The page gives up the first request, so the panel shows the second one.
    await targetPage.evaluate(() => window.dispatchEvent(new Event("cancel-first")));
    await expect(field).toHaveValue(SECOND.body);
    await sidePanel.keyboard.type("typed");
    await expect(field).toHaveValue(SECOND.body);
    await sidePanel.keyboard.press("Tab");
    await expect(field).toBeFocused();
  } finally {
    await harness.close();
  }
});
