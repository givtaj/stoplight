import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";

import {
  armCurrentTabFromSidePanel,
  continueUnchangedFromSidePanel,
  dispatchClick,
  holdReadsFromSidePanel,
  launchStoplightHarness,
  setTextAreaValue,
  spreadJson,
  startFixtureRequest,
  waitForFixtureRequest,
  type CapturedRequest,
  type StoplightHarness,
} from "./support";

// These tests compare what the local server receives, byte for byte, with what
// the page sent. Nothing between Chrome and the server is mocked.

type FixtureRequest = Parameters<typeof startFixtureRequest>[1];

async function expectHeld(sidePanel: Page, pathname: string): Promise<void> {
  await expect(sidePanel.locator(".queue-item strong")).toHaveText(pathname);
  await expect(sidePanel.locator("#detail-title")).toHaveText(pathname);
}

async function replaceInHeaders(sidePanel: Page, from: string, to: string): Promise<void> {
  const editor = sidePanel.locator("#headers-editor");
  await expect(editor).toBeEditable();
  const original = await editor.inputValue();
  expect(original).toContain(from);
  await setTextAreaValue(sidePanel, "#headers-editor", original.replace(from, to));
  await expect(sidePanel.locator("#continue-edited-button")).toBeEnabled();
}

/** Sends the request once and lets it through untouched, to learn what Chrome puts on the wire. */
async function sendControl(harness: StoplightHarness, request: FixtureRequest): Promise<CapturedRequest> {
  const { server, sidePanel, targetPage } = harness;
  server.reset();
  const key = await startFixtureRequest(targetPage, request);
  await expectHeld(sidePanel, request.url);
  await continueUnchangedFromSidePanel(sidePanel);
  expect(await waitForFixtureRequest(targetPage, key)).toMatchObject({ ok: true, status: 200 });
  await expect(sidePanel.locator(".queue-item")).toHaveCount(0);
  expect(server.requestsSnapshot).toHaveLength(1);
  const [control] = server.requestsSnapshot;
  server.reset();
  return control;
}

async function finish(harness: StoplightHarness, key: string): Promise<CapturedRequest> {
  const { server, sidePanel, targetPage } = harness;
  expect(await waitForFixtureRequest(targetPage, key)).toMatchObject({ ok: true, status: 200 });
  await expect(sidePanel.locator(".queue-item")).toHaveCount(0);
  await server.expectRequestCountToRemain(1);
  return server.requestsSnapshot[0];
}

test.describe("requests reach the server as the user left them", () => {
  for (const method of ["DELETE", "GET", "POST", "PUT"]) {
    test(`a header edit on a bodyless ${method} sends the new header and adds no body`, async ({}, testInfo) => {
      const harness = await launchStoplightHarness(testInfo);
      try {
        const { server, sidePanel, targetPage } = harness;
        if (method === "GET") await holdReadsFromSidePanel(sidePanel);
        await targetPage.bringToFront();
        await armCurrentTabFromSidePanel(sidePanel, server.origin);
        const request: FixtureRequest = {
          url: `/api/bodyless-${method.toLowerCase()}`,
          method,
          headers: { "x-token": "original" },
        };
        const control = await sendControl(harness, request);
        expect(control.bodyBytes).toEqual([]);

        const key = await startFixtureRequest(targetPage, request);
        await expectHeld(sidePanel, request.url);
        await expect(sidePanel.locator(".queue-item .kind")).toHaveText("empty");
        await expect(sidePanel.locator("#body-editor")).toBeEditable();
        // Nothing has changed yet, so this must behave like Continue Unchanged.
        await expect(sidePanel.locator("#diff-summary")).not.toHaveClass(/changed/);
        await replaceInHeaders(sidePanel, "x-token: original", "x-token: edited");
        await expect(sidePanel.locator("#request-phase")).toHaveText("edited, held");
        await server.expectRequestCountToRemain(0);
        await dispatchClick(sidePanel, "#continue-edited-button");

        const edited = await finish(harness, key);
        expect(edited.method).toBe(method);
        expect(edited.headers["x-token"]).toBe("edited");
        expect(edited.bodyBytes).toEqual([]);
        // Apart from the edited header, the request on the wire is the one Chrome
        // would have sent anyway: no Content-Length: 0 on a GET or DELETE.
        expect({ ...edited.headers, "x-token": "original" }).toEqual(control.headers);
        if (method === "GET" || method === "DELETE") {
          expect(edited.headers).not.toHaveProperty("content-length");
          expect(edited.headers).not.toHaveProperty("content-type");
        }
      } finally {
        await harness.close();
      }
    });
  }

  test("Continue Edited with nothing changed sends the same bytes as Continue Unchanged", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      const original = "first line\r\nsecond line: café 東京\r\n\r\nlast line\r\n";
      const request: FixtureRequest = {
        url: "/api/crlf-untouched",
        headers: { "content-type": "text/plain; charset=utf-8", "x-token": "original" },
        body: original,
      };
      const control = await sendControl(harness, request);
      expect(Buffer.from(control.bodyBytes).toString("utf8")).toBe(original);

      const key = await startFixtureRequest(targetPage, request);
      await expectHeld(sidePanel, request.url);
      const body = sidePanel.locator("#body-editor");
      await expect(body).toBeEditable();
      // A text area reports every line break as LF. Typing and undoing a
      // character leaves a draft that differs from the original only in that.
      const shown = await body.inputValue();
      expect(shown).toBe(original.replaceAll("\r\n", "\n"));
      await setTextAreaValue(sidePanel, "#body-editor", `${shown}x`);
      await expect(sidePanel.locator("#request-phase")).toHaveText("edited, held");
      await setTextAreaValue(sidePanel, "#body-editor", shown);
      await expect(sidePanel.locator("#request-phase")).toHaveText("held");
      await expect(sidePanel.locator("#diff-summary")).not.toHaveClass(/changed/);
      await dispatchClick(sidePanel, "#continue-edited-button");

      const received = await finish(harness, key);
      expect(received.bodyBytes).toEqual(control.bodyBytes);
      expect(received.headers).toEqual(control.headers);
    } finally {
      await harness.close();
    }
  });

  test("a header-only edit leaves a CRLF body untouched and a body edit keeps CRLF", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      const original = "id,name\r\n1,Ada\r\n2,Gräce\r\n";
      const request: FixtureRequest = {
        url: "/api/crlf-edit",
        headers: { "content-type": "text/csv", "x-token": "original" },
        body: original,
      };
      const control = await sendControl(harness, request);

      const headerOnly = await startFixtureRequest(targetPage, request);
      await expectHeld(sidePanel, request.url);
      await replaceInHeaders(sidePanel, "x-token: original", "x-token: edited");
      await expect(sidePanel.locator("#diff-summary")).toHaveClass(/changed/);
      await dispatchClick(sidePanel, "#continue-edited-button");
      const afterHeaderEdit = await finish(harness, headerOnly);
      expect(afterHeaderEdit.bodyBytes).toEqual(control.bodyBytes);
      expect({ ...afterHeaderEdit.headers, "x-token": "original" }).toEqual(control.headers);
      expect(afterHeaderEdit.headers["x-token"]).toBe("edited");

      server.reset();
      const bodyEdit = await startFixtureRequest(targetPage, request);
      await expectHeld(sidePanel, request.url);
      const shown = await sidePanel.locator("#body-editor").inputValue();
      await setTextAreaValue(sidePanel, "#body-editor", shown.replace("1,Ada", "1,Ada Lovelace"));
      await expect(sidePanel.locator("#request-phase")).toHaveText("edited, held");
      await dispatchClick(sidePanel, "#continue-edited-button");
      const afterBodyEdit = await finish(harness, bodyEdit);
      const expected = Buffer.from(original.replace("1,Ada", "1,Ada Lovelace"), "utf8");
      expect(Buffer.from(afterBodyEdit.bodyBytes).toString("utf8")).toBe(expected.toString("utf8"));
      expect(afterBodyEdit.bodyBytes).toEqual([...expected]);
      expect(afterBodyEdit.headers["content-length"]).toBe(String(expected.byteLength));
      expect(afterBodyEdit.headers["x-token"]).toBe("original");
      expect(afterBodyEdit.headers["content-type"]).toBe("text/csv");
    } finally {
      await harness.close();
    }
  });

  for (const { name, contentType, body, from, to } of [
    { name: "a one-line JSON body", contentType: "application/json", body: '{"title":"Buy milk","tags":["a","b"],"n":{"x":1.5,"none":[]}}', from: "milk", to: "silk" },
    { name: "a body with CR line breaks", contentType: "text/plain", body: "MSH|^~\\&|LAB|A\rPID|1||Doe^Jane\rOBX|1|NM|5\r", from: "Jane", to: "Jana" },
    { name: "a body with mixed line breaks", contentType: "text/plain", body: "one\r\ntwo\nthree\rfour\n", from: "three", to: "thrEe" },
  ]) {
    test(`one letter changed in ${name} changes nothing else`, async ({}, testInfo) => {
      test.fail(true, "Not repaired yet.");
      const harness = await launchStoplightHarness(testInfo);
      try {
        const { server, sidePanel, targetPage } = harness;
        await targetPage.bringToFront();
        await armCurrentTabFromSidePanel(sidePanel, server.origin);
        server.reset();
        const key = await startFixtureRequest(targetPage, { url: "/api/one-letter", headers: { "content-type": contentType }, body });
        await expectHeld(sidePanel, "/api/one-letter");
        const shown = await sidePanel.locator("#body-editor").inputValue();
        await setTextAreaValue(sidePanel, "#body-editor", shown.replace(from, to));
        await expect(sidePanel.locator("#diff-summary")).toHaveText("Body edited");
        await dispatchClick(sidePanel, "#continue-edited-button");
        const received = await finish(harness, key);
        console.log(`Without the repair, one letter changed in ${name}: the server received ${JSON.stringify(received.body)}`);
        expect(received.body).toBe(body.replace(from, to));
        expect(received.bodyBytes).toEqual([...Buffer.from(body.replace(from, to))]);
      } finally {
        await harness.close();
      }
    });
  }

  test("a header value that is not valid UTF-8 is shown as the page sent it and locks the headers", async ({}, testInfo) => {
    test.fail(true, "Not repaired yet.");
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      const otherSite = server.origin.replace("127.0.0.1", "localhost");
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      await setTextAreaValue(sidePanel, "#allowlist-input", `${server.origin}\n${otherSite}`);
      await dispatchClick(sidePanel, "#save-allowlist-button");
      await expect(sidePanel.locator("#allowlist-count")).toHaveText("2 origins");
      const headers = sidePanel.locator("#headers-editor");
      const hint = sidePanel.locator("#headers-hint");
      const summary = sidePanel.locator("#diff-summary");

      // Chrome mostly announces a call to another site only after it has paused it.
      for (const site of [server.origin, otherSite]) {
        server.reset();
        // fetch() sends each letter up to U+00FF as one byte. Chrome could send this value on only unchanged.
        const key = await startFixtureRequest(targetPage, {
          url: `${site}/api/latin1-header`,
          headers: { "content-type": "text/plain", "x-name": "José Müller", "x-note": "original" },
          body: "original",
        });
        if (site === otherSite) {
          await expect(sidePanel.locator(".queue-item .kind")).toHaveText("CORS preflight");
          await continueUnchangedFromSidePanel(sidePanel);
        }
        await expect(headers).toHaveValue(/^x-name: José Müller$/mu).catch(async (error: Error) => {
          const shown = (await headers.inputValue()).match(/^x-name: .*$/mu)?.[0];
          await replaceInHeaders(sidePanel, "x-note: original", "x-note: edited");
          await dispatchClick(sidePanel, "#continue-edited-button");
          const { headers: received } = await finish(harness, key);
          console.log(`Without the repair, another header edited: the panel showed ${JSON.stringify(shown)}, the server received x-name ${JSON.stringify(received["x-name"])} instead of "José Müller"`);
          throw error;
        });
        await expect(headers).not.toBeEditable();
        await sidePanel.locator("#header-settings").evaluate((details: HTMLDetailsElement) => { details.open = true; });
        await expect(hint).toBeVisible();
        await expect(hint).toHaveText(/not valid UTF-8.*The body can still be edited\.$/u);
        await expect(summary).toHaveText("No changes");
        await setTextAreaValue(sidePanel, "#body-editor", "edited");
        await expect(summary).toHaveText("Body edited (-2 characters)");
        await dispatchClick(sidePanel, "#continue-edited-button");
        const received = await finish(harness, key);
        // Node reads each byte of a header value as one character.
        expect(received.headers["x-name"]).toBe("José Müller");
        expect(received.body).toBe("edited");
      }
    } finally {
      await harness.close();
    }
  });

  test("a no-break space around a header value stays when another header is edited", async ({}, testInfo) => {
    test.fail(true, "Not repaired yet.");
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      server.reset();
      // Sent as UTF-8, so the headers can be edited. Each character of this text is one byte.
      const value = Buffer.from("\u00a0both ends\u00a0").toString("latin1");
      const key = await startFixtureRequest(targetPage, {
        url: "/api/no-break-space",
        headers: { "x-name": value, "x-note": "original" },
        body: "original",
      });
      await expect(sidePanel.locator("#headers-editor")).toHaveValue(/^x-name: \u00a0both ends\u00a0$/mu).catch(async (error: Error) => {
        await replaceInHeaders(sidePanel, "x-note: original", "x-note: edited");
        await dispatchClick(sidePanel, "#continue-edited-button");
        const { headers: received } = await finish(harness, key);
        console.log(`Without the repair, another header edited: the server received x-name ${JSON.stringify(received["x-name"])} instead of ${JSON.stringify(value)}`);
        throw error;
      });
      await replaceInHeaders(sidePanel, "x-note: original", "x-note: edited");
      await expect(sidePanel.locator("#diff-summary")).toHaveText("1 header changed");
      await dispatchClick(sidePanel, "#continue-edited-button");
      const received = await finish(harness, key);
      expect(received.headers["x-name"]).toBe(value);
      expect(received.headers["x-note"]).toBe("edited");
      expect(received.body).toBe("original");
    } finally {
      await harness.close();
    }
  });

  test("a body that is not valid UTF-8 is shown as binary and survives a header edit", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      server.reset();
      // Declared as text, but 0xFF, 0xFE and the cut-off sequence at the end are
      // not UTF-8. Chrome's text preview of this body silently drops them.
      const bytes = [0x6e, 0x61, 0x6d, 0x65, 0x3d, 0xff, 0xfe, 0x4a, 0x6f, 0x73, 0xe9, 0x26, 0x78, 0x3d, 0xe2, 0x82];
      const request: FixtureRequest = {
        url: "/api/latin1-form",
        headers: { "content-type": "text/plain", "x-token": "original" },
        body: bytes,
      };

      const key = await startFixtureRequest(targetPage, request);
      await expectHeld(sidePanel, request.url);
      await expect(sidePanel.locator(".queue-item .kind")).toHaveText("binary");
      await expect(sidePanel.locator("#body-editor")).not.toBeEditable();
      await expect(sidePanel.locator("#body-hint")).toContainText("not valid UTF-8");
      await expect(sidePanel.locator("#body-hint")).toContainText("Headers can still be edited.");
      await expect(sidePanel.locator("#continue-edited-button")).toBeDisabled();
      await expect(sidePanel.locator("#continue-unchanged-button")).toBeEnabled();
      await replaceInHeaders(sidePanel, "x-token: original", "x-token: edited");
      await server.expectRequestCountToRemain(0);
      await dispatchClick(sidePanel, "#continue-edited-button");

      const received = await finish(harness, key);
      expect(received.bodyBytes).toEqual(bytes);
      expect(received.headers["x-token"]).toBe("edited");
      expect(received.headers["content-type"]).toBe("text/plain");
      expect(received.headers["content-length"]).toBe(String(bytes.length));
    } finally {
      await harness.close();
    }
  });

  test("header edits on inspect-only bodies leave binary, multipart and oversized bytes untouched", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      server.reset();

      // Declared binary payload.
      const binary = [0, 1, 127, 128, 192, 255, 13, 10, 0];
      const binaryKey = await startFixtureRequest(targetPage, {
        url: "/api/binary-header-edit",
        headers: { "content-type": "application/octet-stream", "x-token": "original" },
        body: binary,
      });
      await expectHeld(sidePanel, "/api/binary-header-edit");
      await expect(sidePanel.locator("#body-editor")).not.toBeEditable();
      await expect(sidePanel.locator("#body-hint")).toContainText("Binary payloads are inspect-only in v1.");
      await replaceInHeaders(sidePanel, "x-token: original", "x-token: edited");
      await dispatchClick(sidePanel, "#continue-edited-button");
      const binaryReceived = await finish(harness, binaryKey);
      expect(binaryReceived.bodyBytes).toEqual(binary);
      expect(binaryReceived.headers["x-token"]).toBe("edited");
      expect(binaryReceived.headers["content-type"]).toBe("application/octet-stream");

      // Multipart form with a file read from disk. Chrome does not hand file
      // contents to the debugger, so only Chrome itself can send them on.
      server.reset();
      const fileBytes = Buffer.from([0, 255, 254, 13, 10, 37, 80, 68, 70, 0, 128, 129]);
      const filePath = testInfo.outputPath("upload.bin");
      fs.writeFileSync(filePath, fileBytes);
      await targetPage.evaluate(() => {
        const input = document.createElement("input");
        input.type = "file";
        input.id = "upload-input";
        document.body.append(input);
      });
      await targetPage.setInputFiles("#upload-input", filePath);
      await targetPage.evaluate(() => {
        const input = document.querySelector<HTMLInputElement>("#upload-input")!;
        const form = new FormData();
        form.append("note", "café");
        form.append("attachment", input.files![0]);
        const win = window as Window & { __stoplightUpload?: Promise<number> };
        win.__stoplightUpload = fetch("/api/upload-header-edit", {
          method: "POST",
          headers: { "x-token": "original" },
          body: form,
        }).then((response) => response.status);
      });
      await expectHeld(sidePanel, "/api/upload-header-edit");
      await expect(sidePanel.locator("#body-editor")).not.toBeEditable();
      await expect(sidePanel.locator("#body-hint")).toContainText("Multipart payloads are inspect-only in v1.");
      await replaceInHeaders(sidePanel, "x-token: original", "x-token: edited");
      await dispatchClick(sidePanel, "#continue-edited-button");
      expect(await targetPage.evaluate(() => (window as Window & { __stoplightUpload?: Promise<number> }).__stoplightUpload)).toBe(200);
      const upload = await server.waitForRequest((entry) => entry.path === "/api/upload-header-edit");
      const uploadBody = Buffer.from(upload.bodyBytes);
      expect(upload.headers["x-token"]).toBe("edited");
      expect(String(upload.headers["content-type"])).toMatch(/^multipart\/form-data; boundary=/);
      const boundary = String(upload.headers["content-type"]).split("boundary=")[1];
      expect(uploadBody.includes(Buffer.from(`--${boundary}--\r\n`))).toBe(true);
      expect(uploadBody.includes(Buffer.from("café", "utf8"))).toBe(true);
      expect(uploadBody.includes(Buffer.concat([Buffer.from("\r\n\r\n"), fileBytes, Buffer.from(`\r\n--${boundary}`)]))).toBe(true);
      expect(upload.headers["content-length"]).toBe(String(uploadBody.byteLength));
      await expect(sidePanel.locator(".queue-item")).toHaveCount(0);

      // Text larger than the one-MiB preview.
      server.reset();
      const large = `start\n${"界\u{1F642}".repeat(200_000)}\nend`;
      const largeBytes = Buffer.from(large, "utf8");
      expect(largeBytes.byteLength).toBeGreaterThan(1024 * 1024);
      const largeKey = await startFixtureRequest(targetPage, {
        url: "/api/oversized-header-edit",
        headers: { "content-type": "text/plain; charset=utf-8", "x-token": "original" },
        body: large,
      });
      await expectHeld(sidePanel, "/api/oversized-header-edit");
      await expect(sidePanel.locator("#body-editor")).not.toBeEditable();
      await expect(sidePanel.locator("#body-hint")).toContainText("truncated");
      await replaceInHeaders(sidePanel, "x-token: original", "x-token: edited");
      await dispatchClick(sidePanel, "#continue-edited-button");
      const largeReceived = await finish(harness, largeKey);
      expect(Buffer.from(largeReceived.bodyBytes).equals(largeBytes)).toBe(true);
      expect(largeReceived.headers["x-token"]).toBe("edited");
    } finally {
      await harness.close();
    }
  });

  test("a header edit on a streaming upload Chrome cannot preview leaves the stream untouched", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo, { http2: true });
    try {
      const { server, sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);
      server.reset();

      const expected = await targetPage.evaluate(() => {
        const bytes = new TextEncoder().encode("streamed: café 東京\nsecond chunk\n");
        let offset = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (offset === bytes.length) {
              controller.close();
              return;
            }
            const end = Math.min(offset + 5, bytes.length);
            controller.enqueue(bytes.slice(offset, end));
            offset = end;
          },
        });
        const request = new Request(new URL("/api/stream-header-edit", location.href), {
          method: "POST",
          headers: { "content-type": "text/plain; charset=utf-8", "x-token": "original" },
          body: stream,
          duplex: "half",
        } as RequestInit & { duplex: "half" });
        const win = window as Window & { __stoplightStream?: Promise<number> };
        win.__stoplightStream = fetch(request).then((response) => response.status);
        return Array.from(bytes);
      });

      await expectHeld(sidePanel, "/api/stream-header-edit");
      await expect(sidePanel.locator("#body-hint")).toContainText(/unavailable/i);
      await expect(sidePanel.locator("#body-editor")).not.toBeEditable();
      await replaceInHeaders(sidePanel, "x-token: original", "x-token: edited");
      await dispatchClick(sidePanel, "#continue-edited-button");
      expect(await targetPage.evaluate(() => (window as Window & { __stoplightStream?: Promise<number> }).__stoplightStream)).toBe(200);
      const received = await server.waitForRequest((entry) => entry.path === "/api/stream-header-edit");
      expect(received.bodyBytes).toEqual(expected);
      expect(received.httpVersion).toBe("2.0");
      expect(received.headers["x-token"]).toBe("edited");
      expect(received.headers["content-type"]).toBe("text/plain; charset=utf-8");
    } finally {
      await harness.close();
    }
  });

  test("GraphQL, NDJSON, YAML and AWS JSON bodies are editable text", async ({}, testInfo) => {
    const harness = await launchStoplightHarness(testInfo);
    try {
      const { server, sidePanel, targetPage } = harness;
      await targetPage.bringToFront();
      await armCurrentTabFromSidePanel(sidePanel, server.origin);

      const cases = [
        { contentType: "application/graphql", kind: "text", body: "query { order(id: 7) { status } }", from: "id: 7", to: "id: 8" },
        { contentType: "application/x-ndjson", kind: "text", body: '{"n":1}\n{"n":2}\n', from: '"n":2', to: '"n":3' },
        { contentType: "application/yaml", kind: "text", body: "status: pending\nitems:\n  - tea\n", from: "pending", to: "shipped" },
        { contentType: "application/x-amz-json-1.1", kind: "json", body: '{"TableName":"orders"}', from: "orders", to: "refunds" },
        { contentType: "application/x-amz-json-1.0", kind: "json", body: '{"QueueUrl":"a"}', from: '"a"', to: '"b"' },
      ];
      for (const [index, entry] of cases.entries()) {
        server.reset();
        const url = `/api/text-format-${index}`;
        const key = await startFixtureRequest(targetPage, {
          url,
          headers: { "content-type": entry.contentType },
          body: entry.body,
        });
        await expectHeld(sidePanel, url);
        await expect(sidePanel.locator(".queue-item .kind")).toHaveText(entry.kind);
        const editor = sidePanel.locator("#body-editor");
        await expect(editor).toBeEditable();
        await expect(editor).toHaveValue(entry.kind === "json" ? spreadJson(entry.body) : entry.body);
        const edited = entry.body.replace(entry.from, entry.to);
        expect(edited).not.toBe(entry.body);
        await setTextAreaValue(sidePanel, "#body-editor", edited);
        await expect(sidePanel.locator("#request-phase")).toHaveText("edited, held");
        await dispatchClick(sidePanel, "#continue-edited-button");
        const received = await finish(harness, key);
        expect(received.body).toBe(edited);
        expect(received.headers["content-type"]).toBe(entry.contentType);
      }
    } finally {
      await harness.close();
    }
  });
});
