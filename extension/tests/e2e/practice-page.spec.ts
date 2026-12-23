import { expect, test, type Route } from "@playwright/test";

import {
  armCurrentTabFromSidePanel,
  continueEditedFromSidePanel,
  continueUnchangedFromSidePanel,
  holdReadsFromSidePanel,
  launchStoplightHarness,
  PRACTICE_PAGE,
  type StoplightHarness,
} from "./support";

async function openPracticePage({ sidePanel, targetPage }: StoplightHarness) {
  await targetPage.goto(PRACTICE_PAGE);
  await targetPage.bringToFront();
  await sidePanel.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(sidePanel.locator("#arm-target-url")).toHaveText(PRACTICE_PAGE);
  return {
    addNote: targetPage.getByRole("button", { name: "Add note" }),
    // The message sits in the live region, next to the result, which is hidden until there is one.
    message: targetPage.getByRole("status").locator("#message"),
    received: targetPage.locator("#received"),
  };
}

test("the practice page says it is waiting and sends one note, also while reads are held", async ({}, testInfo) => {
  const harness = await launchStoplightHarness(testInfo, { practicePage: true });
  try {
    const { server, sidePanel, targetPage } = harness;
    const { addNote, message, received } = await openPracticePage(harness);
    // Versions up to 0.1.0-alpha.7 always hold reads.
    await holdReadsFromSidePanel(sidePanel);
    await armCurrentTabFromSidePanel(sidePanel, PRACTICE_PAGE);

    await addNote.dblclick();
    await targetPage.getByLabel("Title").press("Enter");
    await expect.soft(message).toContainText("Waiting for the server.");
    await expect(sidePanel.locator(".queue-item")).not.toHaveCount(0);
    expect(server.requestsSnapshot).toEqual([]);
    await continueUnchangedFromSidePanel(sidePanel);

    await expect(received).toHaveText("Red light");
    // A second note would still be held here.
    await expect(sidePanel.locator(".queue-item")).toHaveCount(0);
    await server.expectRequestCountToRemain(1);
  } finally {
    await harness.close();
  }
});

test("the practice page explains broken JSON and takes the next note", async ({}, testInfo) => {
  const harness = await launchStoplightHarness(testInfo, { practicePage: true });
  try {
    const { server, sidePanel } = harness;
    const { addNote, message, received } = await openPracticePage(harness);
    await armCurrentTabFromSidePanel(sidePanel, PRACTICE_PAGE);

    await addNote.click();
    await expect(sidePanel.locator(".queue-item")).toHaveCount(1);
    await continueEditedFromSidePanel(sidePanel, { bodyText: '{"title":"Green light}' });
    await expect(message).toHaveText("The server refused the note. The body is not valid JSON. Check the quotes, commas and braces. Choose Add note to try again.");
    await expect(received).toBeHidden();

    await addNote.click();
    await expect(sidePanel.locator(".queue-item")).toHaveCount(1);
    await continueUnchangedFromSidePanel(sidePanel);
    await expect(received).toHaveText("Red light");
    await server.expectRequestCountToRemain(2);
  } finally {
    await harness.close();
  }
});

test("the practice page explains a note without a usable reply and takes the next one", async ({}, testInfo) => {
  const harness = await launchStoplightHarness(testInfo, { practicePage: true });
  try {
    const { addNote, message, received } = await openPracticePage(harness);
    const failures = [
      (route: Route) => route.abort(),
      (route: Route) => route.fulfill({ status: 502, contentType: "text/html", body: "<h1>Bad gateway</h1>" }),
    ];
    for (const fail of failures) {
      await harness.targetPage.route("**/api/notes", fail);
      await addNote.click();
      await expect.soft(message).toHaveText("The page got no usable reply. The practice page may be busy. Check your internet connection, or try again later.");
      await expect.soft(received).toBeHidden();
      await harness.targetPage.unroute("**/api/notes");
      await addNote.click();
      await expect(received).toHaveText("Red light");
    }
  } finally {
    await harness.close();
  }
});
