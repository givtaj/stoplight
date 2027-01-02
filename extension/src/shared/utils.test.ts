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
  sameHeaders,
  sentBody,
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

  it("cuts only spaces and tabs around a header value", () => {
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

  describe("what an edited body sends", () => {
    const json = (text: string) => ({ kind: "json" as const, text });
    const plain = (text: string) => ({ kind: "text" as const, text });

    it("takes back the spread of one-line JSON", () => {
      // An x in the first and in the last text leaves all the lines between them to be taken back.
      const edit = (text: string) => {
        const last = text.lastIndexOf('"');
        return `${text.slice(0, last)}x${text.slice(last)}`.replace('"', '"x');
      };
      for (const text of [
        '{"title":"Buy milk","tags":["a","b"],"n":{"x":1.5,"none":[],"empty":{}},"end":""}',
        JSON.stringify({ 'a": "b': '{"c": [1, 2]}, \\', "new\nline": ",\n  }", "sign\u2028": "\u2028  \u2029" }),
        '["a",[1,[2,[]]],{},"b"]',
      ]) {
        const shown = formatJsonBody(json(text));
        expect(shown).not.toBe(text);
        expect(sentBody(shown, json(text))).toBe(text);
        expect(sentBody(edit(shown), json(text))).toBe(edit(text));
      }
    });

    it("keeps everything typed into JSON, also when it is no valid JSON any more", () => {
      const text = '{"title":"Dear Ana, thanks","price":1.5,"done":true,"tags":["a","b"]}';
      const shown = formatJsonBody(json(text));
      const edits = [
        ["Dear", "Dear "],
        ["Ana, ", "Ana,\n"],
        ["1.5", "1.0"],
        ["true", "yes"],
        ['"b"', '"b'],
      ];
      for (const [from, to] of edits) {
        expect(sentBody(shown.replace(from, to), json(text))).toBe(text.replace(from, to));
      }
      const all = (start: string) => edits.reduce((result, [from, to]) => result.replace(from, to), start);
      expect(sentBody(all(shown), json(text))).toBe(all(text));

      expect(sentBody(shown.replace("true,", 'true,\n  "new": [\n    1\n  ],'), json(text)))
        .toBe(text.replace("true,", 'true,"new":[1],'));
      expect(sentBody(`${shown.replace("true", "false")}\n`, json(text))).toBe(`${text.replace("true", "false")}\n`);
    });

    it("gives every line of other text its own line break back", () => {
      const mixed = "one\r\ntwo\nthree\rfour\n";
      for (const [original, draft, sent] of [
        ["a\rb\rc\r", "A\nb\nC\n", "A\rb\rC\r"],
        ["a\r\nb\r\nc", "a\nnew\nb\nc\n", "a\r\nnew\r\nb\r\nc\r\n"],
        ["a\nb\nc", "a\nc", "a\nc"],
        ["one line", "one\nline", "one\nline"],
        ["a\rb\n\nc", "a\n\nc", "a\r\r\nc"],
        [mixed, "one\ntwo\nthree\nfour\n", mixed],
        [mixed, "ONE\ntwo\nthree\nFOUR\n", "ONE\r\ntwo\nthree\rFOUR\n"],
        [mixed, "one\ntwo\nnew\nthree\nfour\n", "one\r\ntwo\nnew\nthree\rfour\n"],
        [mixed, "one\nthree\nfour\n", "one\r\nthree\rfour\n"],
        [mixed, "new\none\ntwo\nthree\nFOUR\n", "new\r\none\r\ntwo\nthree\rFOUR\n"],
        [mixed, "ONE\nthree\nFOUR\n", "ONE\r\nthree\rFOUR\n"],
      ]) {
        expect(sentBody(draft, plain(original))).toBe(sent);
      }
    });

    it("changes nothing but the one letter that was changed, wherever it stands", () => {
      for (const body of [
        json('{"to":"Ana, [b]","n":{"x":[1,2],"none":[]}}'),
        plain("MSH|A\rPID|1\r"),
        plain("a\r\nbc\r\n"),
        plain("one\r\ntwo\n\nthree\rfour\n"),
      ]) {
        const shown = normalizeNewlines(formatJsonBody(body));
        let place = 0;
        let shownPlace = 0;
        for (const letter of body.text.match(/\r\n|[^]/gu) ?? []) {
          shownPlace = shown.indexOf(normalizeNewlines(letter), shownPlace);
          for (const typed of ["x", "", "\n"]) {
            const draft = shown.slice(0, shownPlace) + typed + shown.slice(shownPlace + 1);
            const right = body.text.slice(0, place) + typed + body.text.slice(place + letter.length);
            const sent = sentBody(draft, body);
            // A line break typed into other text may be of any kind, but it has to arrive.
            if (typed === "\n" && body.kind === "text") expect(normalizeNewlines(sent)).toBe(draft);
            else expect(sent).toBe(right);
          }
          place += letter.length;
          shownPlace += 1;
        }
      }
    });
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
