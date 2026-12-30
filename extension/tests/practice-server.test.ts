import { describe, expect, it } from "vitest";

import practiceServer from "../../practice/worker.mjs";

function send(path: string, init?: RequestInit): Promise<Response> {
  return practiceServer.fetch(new Request(`https://practice.test${path}`, init));
}

function post(body: BodyInit): Promise<Response> {
  return send("/api/notes", { method: "POST", body });
}

describe("practice server", () => {
  it("returns the title exactly as received, and only that", async () => {
    const title = " Green “light” 🟢\n";
    const response = await post(JSON.stringify({ title, category: "Home" }));
    expect(response.status).toBe(201);
    // No cookie and no CORS header.
    expect(Object.fromEntries(response.headers)).toEqual({
      "cache-control": "no-store",
      "content-type": "application/json",
      "x-content-type-options": "nosniff",
    });
    expect(await response.json()).toEqual({ title });
  });

  it.each([
    ["one character", { title: "x" }],
    ["100 characters", { title: "x".repeat(100) }],
  ])("accepts a title of %s", async (_label, note) => {
    const response = await post(JSON.stringify(note));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(note);
  });

  it.each([
    ["broken JSON", '{"title":"Green light}', /not valid JSON/],
    ["an empty body", "", /not valid JSON/],
    ["text that is not UTF-8", Uint8Array.from(Buffer.from('{"title":"café"}', "latin1")), /not valid JSON/],
    ["no title", "{}", /title/],
    ["no object", "null", /title/],
    ["a title that is not text", '{"title":5}', /title/],
    ["an empty title", '{"title":""}', /title/],
    ["a title of 101 characters", JSON.stringify({ title: "x".repeat(101) }), /title/],
  ])("refuses %s and says why", async (_label, body, reason) => {
    const response = await post(body);
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json()).error).toMatch(reason);
  });

  it("reads 4 KB and refuses a longer body without reading it all", async () => {
    const note = '{"title":"Green light"}';
    expect((await post(note.padEnd(4096))).status).toBe(201);
    expect((await post(note.padEnd(4097))).status).toBe(400);

    let chunks = 0;
    const endless = new ReadableStream({
      pull(controller) {
        chunks += 1;
        if (chunks > 20) throw new Error("The server kept reading.");
        controller.enqueue(new Uint8Array(1024).fill(0x20));
      },
    });
    const response = await send("/api/notes", { method: "POST", body: endless, duplex: "half" } as RequestInit);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/4 KB/);
  });

  it.each(["GET", "HEAD", "PUT", "DELETE", "OPTIONS"])("answers %s on the notes path with 405", async (method) => {
    const response = await send("/api/notes", { method });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });

  it.each(["/", "/api/notes/", "/api/other"])("answers %s with 404", async (path) => {
    expect((await send(path, { method: "POST", body: '{"title":"Green light"}' })).status).toBe(404);
  });
});
