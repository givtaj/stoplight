import { expect, test } from "@playwright/test";

import {
  armCurrentTabFromSidePanel,
  dispatchClick,
  launchStoplightHarness,
  setTextAreaValue,
  spreadJson,
  startFixtureRequest,
  waitForFixtureRequest,
} from "./support";

test("comparing and restoring a body keeps the header edit and other requests separate", async ({}, testInfo) => {
  const harness = await launchStoplightHarness(testInfo);
  try {
    const { server, sidePanel, targetPage } = harness;
    await sidePanel.setViewportSize({ width: 320, height: 709 });
    await targetPage.bringToFront();
    await armCurrentTabFromSidePanel(sidePanel, server.origin);
    server.reset();

    const queue = sidePanel.locator(".queue-item");
    const body = sidePanel.locator("#body-editor");
    const headers = sidePanel.locator("#headers-editor");
    const compare = sidePanel.locator("#compare-button");
    const original = sidePanel.locator("#original-body");
    const expectClosed = async () => {
      await expect(original).toBeHidden();
      await expect(original).toHaveText("");
    };

    const firstBody = JSON.stringify({ title: '<b>"Red light"</b>', text: "x".repeat(100) });
    const first = await startFixtureRequest(targetPage, {
      url: "/api/first",
      headers: { "content-type": "application/json", "x-note": "original" },
      body: firstBody,
    });
    await expect(body).toHaveValue(spreadJson(firstBody));
    const second = await startFixtureRequest(targetPage, { url: "/api/second", body: "second" });
    await expect(queue).toHaveCount(2);

    const editedHeaders = (await headers.inputValue()).replace("x-note: original", "x-note: edited");
    await setTextAreaValue(sidePanel, "#headers-editor", editedHeaders);
    await body.fill('{"title":"Green light"}');
    await compare.click();
    await expect(original).toBeVisible();
    await expect(original).toHaveJSProperty("isContentEditable", false);
    expect(await original.textContent()).toBe(firstBody);
    await expect(original.locator("b")).toHaveCount(0);
    expect(await sidePanel.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    await queue.nth(1).click();
    await expectClosed();
    await expect(body).toHaveValue("second");
    await body.fill("second draft");
    await queue.first().click();
    await expect(body).toHaveValue('{"title":"Green light"}');
    await compare.click();
    await sidePanel.locator("#restore-body-button").click();
    await expect(body).toHaveValue(spreadJson(firstBody));
    await expect(headers).toHaveValue(editedHeaders);
    await server.expectRequestCountToRemain(0);

    await sidePanel.locator("#continue-edited-button").click();
    expect(await waitForFixtureRequest(targetPage, first)).toMatchObject({ ok: true, status: 200 });
    await expect(body).toHaveValue("second draft");
    await expectClosed();
    await compare.click();
    await expect(original).toHaveText("second");
    await server.expectRequestCountToRemain(1);
    await sidePanel.locator("#continue-unchanged-button").click();
    expect(await waitForFixtureRequest(targetPage, second)).toMatchObject({ ok: true, status: 200 });
    await expect(queue).toHaveCount(0);
    await expectClosed();
    expect(server.requestsSnapshot).toMatchObject([
      { path: "/api/first", body: firstBody, headers: { "x-note": "edited" } },
      { path: "/api/second", body: "second" },
    ]);
    expect(server.requestsSnapshot[1].headers).not.toHaveProperty("x-note");
  } finally {
    await harness.close();
  }
});

test("the queue marks every request with an edited draft until the edit is undone", async ({}, testInfo) => {
  const harness = await launchStoplightHarness(testInfo);
  try {
    const { server, sidePanel, targetPage } = harness;
    await armCurrentTabFromSidePanel(sidePanel, server.origin);
    const queue = sidePanel.locator(".queue-item");
    const kinds = queue.locator(".kind");
    const body = sidePanel.locator("#body-editor");
    const headers = sidePanel.locator("#headers-editor");
    for (const [index, name] of ["first", "second", "third"].entries()) {
      await startFixtureRequest(targetPage, { url: `/api/${name}`, headers: { "content-type": "text/plain" }, body: name });
      await expect(queue).toHaveCount(index + 1);
    }

    // Selecting a request makes a draft of it. That alone is no edit.
    await queue.nth(1).click();
    await expect(body).toHaveValue("second");
    await expect(kinds).toHaveText(["text", "text", "text"]);
    await body.fill("second draft");
    await expect(kinds).toHaveText(["text", "Edited", "text"]);

    await queue.nth(2).click();
    const original = await headers.inputValue();
    await setTextAreaValue(sidePanel, "#headers-editor", `${original}\nmissing-colon`);
    await queue.first().click();
    await expect(kinds).toHaveText(["text", "Edited", "Edited"]);
    await expect(queue.nth(1)).toHaveAccessibleName(/\/api\/second .*Edited/);

    await queue.nth(1).click();
    await sidePanel.locator("#restore-body-button").click();
    await expect(kinds).toHaveText(["text", "text", "Edited"]);
    await queue.nth(2).click();
    await headers.fill(original);
    await expect(kinds).toHaveText(["text", "text", "text"]);
    await server.expectRequestCountToRemain(0);
  } finally {
    await harness.close();
  }
});

test("a control character in a header value blocks neither the comparison nor an edit", async ({}, testInfo) => {
  // Node's strict parser would refuse this page's requests.
  const harness = await launchStoplightHarness(testInfo, { insecureHTTPParser: true });
  try {
    const { server, sidePanel, targetPage } = harness;
    await armCurrentTabFromSidePanel(sidePanel, server.origin);
    const kind = sidePanel.locator(".queue-item .kind");
    const body = sidePanel.locator("#body-editor");
    const headers = sidePanel.locator("#headers-editor");
    const summary = sidePanel.locator("#diff-summary");
    const control = "a\u0001\u007fb";
    const hold = async (url: string) => {
      const key = await startFixtureRequest(targetPage, {
        url,
        headers: { "content-type": "text/plain", "x-control": control, "x-note": "original" },
        body: "original",
      });
      await expect(body).toHaveValue("original");
      await expect(summary).toHaveText("No changes");
      await expect(kind).toHaveText("text");
      return key;
    };
    const continueEdited = async (key: string) => {
      await expect(kind).toHaveText("Edited");
      // Two real clicks this close together would count as one double click.
      await dispatchClick(sidePanel, "#continue-edited-button");
      expect(await waitForFixtureRequest(targetPage, key)).toMatchObject({ ok: true, status: 200 });
      await expect(kind).toHaveCount(0);
    };

    const bodyEdit = await hold("/api/body");
    await body.fill("draft");
    await expect(summary).toHaveText("Body edited (-3 characters)");
    await continueEdited(bodyEdit);

    const headerEdit = await hold("/api/header");
    await setTextAreaValue(sidePanel, "#headers-editor", (await headers.inputValue()).replace("x-note: original", "x-note: edited"));
    await expect(summary).toHaveText("1 header changed");
    await continueEdited(headerEdit);

    expect(server.requestsSnapshot).toMatchObject([
      { path: "/api/body", body: "draft", headers: { "x-control": control, "x-note": "original" } },
      { path: "/api/header", body: "original", headers: { "x-control": control, "x-note": "edited" } },
    ]);
  } finally {
    await harness.close();
  }
});

test("a JSON body typed back to its original line counts as unedited", async ({}, testInfo) => {
  const harness = await launchStoplightHarness(testInfo);
  try {
    const { server, sidePanel, targetPage } = harness;
    await armCurrentTabFromSidePanel(sidePanel, server.origin);
    const kind = sidePanel.locator(".queue-item .kind");
    const body = sidePanel.locator("#body-editor");
    const summary = sidePanel.locator("#diff-summary");
    const original = '{"title":"Red light","tags":[1,2]}';
    const note = await startFixtureRequest(targetPage, {
      url: "/api/notes",
      headers: { "content-type": "application/json" },
      body: original,
    });
    await expect(body).toHaveValue(spreadJson(original));
    await body.fill(original.replace("Red", "Read"));
    await expect(kind).toHaveText("Edited");
    await expect(summary).toHaveText("Body edited (+1 character)");
    // Line breaks typed after the one line count as themselves, not as a spread body.
    await body.fill(`${original}\n\n`);
    await expect(summary).toHaveText("Body edited (+2 characters)");
    await body.fill(original);
    await expect(kind).toHaveText("json");
    await expect(summary).toHaveText("No changes");
    await expect(sidePanel.locator("#continue-unchanged-button")).toHaveClass(/primary/);

    await sidePanel.locator("#continue-edited-button").click();
    expect(await waitForFixtureRequest(targetPage, note)).toMatchObject({ ok: true, status: 200 });
    expect(server.requestsSnapshot).toMatchObject([{ path: "/api/notes", body: original }]);
  } finally {
    await harness.close();
  }
});

test("the keyboard reaches and selects a body that cannot be edited, and typing leaves it alone", async ({}, testInfo) => {
  const harness = await launchStoplightHarness(testInfo);
  try {
    const { server, sidePanel, targetPage } = harness;
    await armCurrentTabFromSidePanel(sidePanel, server.origin);
    // 0xFF is not valid UTF-8, so the body is shown but only its original bytes can be sent.
    const bytes = [...Buffer.from("name=Ada"), 0xff];
    const held = await startFixtureRequest(targetPage, {
      url: "/api/latin1",
      headers: { "content-type": "text/plain" },
      body: bytes,
    });
    const body = sidePanel.locator("#body-editor");
    await expect(body).toHaveValue(/name=Ada/);
    await expect(body).not.toBeEditable();
    const shown = await body.inputValue();

    await sidePanel.locator(".queue-item").press("Tab");
    await expect(body).toBeFocused();
    await sidePanel.keyboard.press("ControlOrMeta+a");
    expect(await sidePanel.evaluate(() => getSelection()?.toString())).toBe(shown);
    await sidePanel.keyboard.type("x");
    await expect(body).toHaveValue(shown);

    await sidePanel.locator("#continue-unchanged-button").press("Enter");
    expect(await waitForFixtureRequest(targetPage, held)).toMatchObject({ ok: true, status: 200 });
    expect(server.requestsSnapshot).toMatchObject([{ path: "/api/latin1", bodyBytes: bytes }]);
  } finally {
    await harness.close();
  }
});

test("comparing a short note keeps both continue actions in view in a narrow panel", async ({}, testInfo) => {
  const harness = await launchStoplightHarness(testInfo);
  try {
    const { server, sidePanel, targetPage } = harness;
    await sidePanel.setViewportSize({ width: 360, height: 709 });
    await targetPage.bringToFront();
    await armCurrentTabFromSidePanel(sidePanel, server.origin);
    const note = await startFixtureRequest(targetPage, {
      url: "/api/notes",
      headers: { "content-type": "application/json" },
      body: '{"title":"Red light"}',
    });

    await sidePanel.locator("#body-editor").fill('{"title":"Green light"}');
    await sidePanel.locator("#compare-button").press("Enter");
    await expect(sidePanel.locator("#original-body")).toHaveText('{"title":"Red light"}');
    await expect(sidePanel.locator("#continue-unchanged-button")).toBeInViewport({ ratio: 1 });
    await expect(sidePanel.locator("#continue-edited-button")).toBeInViewport({ ratio: 1 });
    await sidePanel.locator("#continue-unchanged-button").press("Enter");
    expect(await waitForFixtureRequest(targetPage, note)).toMatchObject({ ok: true, status: 200 });
    expect(server.requestsSnapshot).toMatchObject([{ path: "/api/notes", body: '{"title":"Red light"}' }]);
  } finally {
    await harness.close();
  }
});

test("an invalid header leaves both ways to continue neutral until corrected", async ({}, testInfo) => {
  const harness = await launchStoplightHarness(testInfo);
  try {
    const { server, sidePanel, targetPage } = harness;
    await armCurrentTabFromSidePanel(sidePanel, server.origin);
    const note = await startFixtureRequest(targetPage, { url: "/api/notes", body: "original" });
    const body = sidePanel.locator("#body-editor");
    const headers = sidePanel.locator("#headers-editor");
    await expect(sidePanel.locator("#continue-unchanged-button")).toHaveClass(/primary/);
    await body.fill("draft");
    await sidePanel.locator("#header-settings > summary").click();
    const before = await headers.inputValue();
    await headers.fill(before + "\nmissing-colon");
    await expect(sidePanel.locator(".detail-actions .primary")).toHaveCount(0);
    await expect(sidePanel.locator("#phase-detail")).toContainText("Review the draft");
    await expect(body).toHaveValue("draft");
    await headers.fill(before);
    await expect(sidePanel.locator("#continue-edited-button")).toHaveClass(/primary/);
    await sidePanel.locator("#continue-edited-button").click();
    expect(await waitForFixtureRequest(targetPage, note)).toMatchObject({ ok: true, status: 200 });
    expect(server.requestsSnapshot).toMatchObject([{ path: "/api/notes", body: "draft" }]);
  } finally {
    await harness.close();
  }
});
