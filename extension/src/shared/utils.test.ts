import { describe, expect, it } from "vitest";

import { EMPTY_SESSION_STATE, type SessionState } from "./types";
import {
  allowlistSiteOrigin,
  formatJsonBody,
  httpOrigin,
  isBodyEdited,
  normalizeNewlines,
  normalizeOrigins,
  parseHeaderText,
  parseOriginList,
  restoreOriginalNewlines,
  sameHeaders,
} from "./utils";

describe("shared utils", () => {
  it("parses raw header text into editable pairs", () => {
    expect(
      parseHeaderText("content-type: application/json\nx-debug: 1"),
    ).toEqual([
      { name: "content-type", value: "application/json" },
      { name: "x-debug", value: "1" },
    ]);
  });

  it("refuses only the characters in a header value that a page cannot send", () => {
    for (const code of [...Array(32).keys(), 0x7f]) {
      const value = `a${String.fromCharCode(code)}b`;
      if (value === "a\0b" || value === "a\rb" || value === "a\nb") {
        expect(() => parseHeaderText(`x-test: ${value}`)).toThrow();
      } else {
        expect(parseHeaderText(`x-test: ${value}`)).toEqual([{ name: "x-test", value }]);
      }
    }
  });

  it.fails("cuts only spaces and tabs around a header value", () => {
    // No-break space, byte order mark, form feed, vertical tab, next line, line separator.
    for (const code of [0xa0, 0xfeff, 0x0c, 0x0b, 0x85, 0x2028]) {
      const mark = String.fromCharCode(code);
      for (const value of [`${mark}end`, `end${mark}`, `a${mark}b`, mark]) {
        const parsed = parseHeaderText(`x-test: \t${value} \t`);
        expect.soft(parsed).toEqual([{ name: "x-test", value }]);
        expect.soft(sameHeaders(parsed, [{ name: "X-Test", value }])).toBe(true);
        expect.soft(sameHeaders(parsed, [{ name: "x-test", value: value.replace(mark, "") }])).toBe(false);
      }
    }
    expect(parseHeaderText("x-empty: \t\n \u00a0\nx-next:1")).toEqual([{ name: "x-empty", value: "" }, { name: "x-next", value: "1" }]);
  });

  it("normalizes origins and drops invalid rows", () => {
    expect(
      normalizeOrigins([
        "https://example.com/path",
        "notaurl",
        "https://api.example.com/v1",
        "https://example.com/dashboard",
      ]),
    ).toEqual(["https://example.com", "https://api.example.com"]);
  });

  it("names typed allowlist entries that are not origins instead of dropping them", () => {
    expect(
      parseOriginList("https://example.com/path\napi.example.com\n\nlocalhost:3000, http://localhost:3000\nchrome://settings\nhttps://example.com"),
    ).toEqual({
      origins: ["https://example.com", "http://localhost:3000"],
      invalid: ["api.example.com", "localhost:3000", "chrome://settings"],
    });
    expect(parseOriginList("  \n")).toEqual({ origins: [], invalid: [] });
  });

  it("accepts only http and https origins", () => {
    expect(httpOrigin("https://example.com:8443/a?b#c")).toBe("https://example.com:8443");
    expect(httpOrigin("http://127.0.0.1:3000")).toBe("http://127.0.0.1:3000");
    for (const value of ["", null, undefined, "example.com", "null", "about:blank", "chrome-extension://abcdefghijklmnop/panel.html"]) {
      expect(httpOrigin(value)).toBeNull();
    }
  });

  it("compares bodies the way the body editor reports them", () => {
    expect(normalizeNewlines("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
    expect(restoreOriginalNewlines("a\nb\nX", "a\r\nb\r\n")).toBe("a\r\nb\r\nX");
    expect(restoreOriginalNewlines("a\r\nb", "a\r\nb\r\n")).toBe("a\r\nb");
    for (const original of ["a\nb", "a\r\nb\nc", "a\rb\r\nc", "no line breaks"]) {
      expect(restoreOriginalNewlines("x\ny", original)).toBe("x\ny");
    }
  });

  it("puts one-line JSON on separate lines and leaves other text alone", () => {
    const json = (text: string) => ({ kind: "json" as const, text });
    expect(formatJsonBody(json('{"a":1,"b":{"c":[1,2]}}'))).toBe('{\n  "a": 1,\n  "b": {\n    "c": [\n      1,\n      2\n    ]\n  }\n}');
    for (const text of ["", "plain text", '{"a":', "42", '"str"', "a=1&b=2", '{\n  "a": 1\n}']) {
      expect(formatJsonBody(json(text))).toBe(text);
    }
  });

  it("formats JSON only when no value, key order or spacing would change", () => {
    for (const text of [
      '{"price":1.10}',
      '{"id":9007199254740993}',
      '{"a":1,"a":2}',
      '{"n":1e3}',
      '{"n":-0}',
      '{"b":1,"1":2}',
      '{"s":"\\u00e9\\/"}',
      '{"a": 1}',
      '{"a":1}\n',
      '{"a":1}\r\n',
    ]) {
      expect(formatJsonBody({ kind: "json", text })).toBe(text);
    }
  });

  it("leaves a body alone when its content type is not JSON", () => {
    for (const kind of ["text", "formUrlEncoded", "xml", "unknown"] as const) {
      expect(formatJsonBody({ kind, text: '{"a":1}' })).toBe('{"a":1}');
    }
  });

  it("counts a body as edited only when more than its line breaks or the spread of one-line JSON differ", () => {
    const json = { kind: "json" as const, text: '{"a":1,"b":[2]}' };
    expect(isBodyEdited(formatJsonBody(json), json)).toBe(false);
    expect(isBodyEdited(json.text, json)).toBe(false);
    expect(isBodyEdited('{"a":1, "b":[2]}', json)).toBe(true);
    expect(isBodyEdited('{"a":1,"b":[3]}', json)).toBe(true);
    expect(isBodyEdited("", json)).toBe(true);

    const lines = { kind: "text" as const, text: "a\r\nb" };
    expect(isBodyEdited("a\nb", lines)).toBe(false);
    expect(isBodyEdited("a\r\nb", lines)).toBe(false);
    expect(isBodyEdited("a\nb\n", lines)).toBe(true);
  });

  it("treats header drafts as unchanged only when names, values and order match", () => {
    const original = [{ name: "content-type", value: "text/plain" }, { name: "x-token", value: "a" }];
    expect(sameHeaders(parseHeaderText("Content-Type:  text/plain\n\nX-TOKEN: a\n"), original)).toBe(true);
    expect(sameHeaders(parseHeaderText("content-type: text/plain\nx-token: A"), original)).toBe(false);
    expect(sameHeaders(parseHeaderText("x-token: a\ncontent-type: text/plain"), original)).toBe(false);
    expect(sameHeaders(parseHeaderText("content-type: text/plain"), original)).toBe(false);
  });

  it("names the site an allowlist belongs to from the tab on screen", () => {
    const target = (tabId: number, url: string): SessionState["armTarget"] => ({
      tabId, tabUrl: url, tabTitle: null, origin: new URL(url).origin, status: "ready", reason: null, source: "activeTab", updatedAtMs: 1,
    });
    const armedOnA: SessionState = {
      ...EMPTY_SESSION_STATE, tabId: 1, tabUrl: "https://a.example/start", debuggerStatus: "attached",
    };

    expect(allowlistSiteOrigin(EMPTY_SESSION_STATE)).toBeNull();
    expect(allowlistSiteOrigin({ ...EMPTY_SESSION_STATE, armTarget: target(2, "https://b.example/") })).toBe("https://b.example");
    // The armed tab has navigated: the list on screen now belongs to the site it shows.
    expect(allowlistSiteOrigin({ ...armedOnA, armTarget: target(1, "https://b.example/next") })).toBe("https://b.example");
    // Another tab is on screen while the session runs: the list is still the session's.
    expect(allowlistSiteOrigin({ ...armedOnA, armTarget: target(2, "https://b.example/") })).toBe("https://a.example");
    // After a detach the old session URL must not be used for the site on screen.
    expect(allowlistSiteOrigin({ ...armedOnA, debuggerStatus: "detached", armTarget: target(2, "https://b.example/") })).toBe("https://b.example");
    expect(allowlistSiteOrigin({
      ...armedOnA, debuggerStatus: "detached",
      armTarget: { ...target(2, "https://b.example/"), tabUrl: "chrome://settings/", origin: "null", status: "unsupported" },
    })).toBeNull();
  });
});
