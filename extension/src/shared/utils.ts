import type { EditableBody, HeaderDraft, SessionState } from "./types";

/** Only spaces and tabs around a value belong to HTTP. A no-break space or a form feed is part of the value. */
function trimValue(value: string): string {
  // The look behind keeps this linear when a value has many spaces inside.
  return value.replace(/^[ \t]+|(?<![ \t])[ \t]+$/gu, "");
}

export function parseHeaderText(raw: string): HeaderDraft[] {
  if (raw.replace(/\r\n/gu, "\n").includes("\r")) {
    throw new Error("Header values cannot contain carriage returns.");
  }
  return raw
    .split(/\r?\n/u)
    .filter((line) => line.trim())
    .map((line) => {
      const separatorIndex = line.indexOf(":");
      if (separatorIndex < 0) {
        throw new Error("Each header must use name: value on its own line.");
      }
      const name = line.slice(0, separatorIndex).trim();
      const value = trimValue(line.slice(separatorIndex + 1));
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u.test(name)) {
        throw new Error("Header name contains invalid characters.");
      }
      // Fetch and Chrome refuse only NUL, CR and LF in a value. The last two cannot get this far.
      if (value.includes("\0")) {
        throw new Error("Header value contains invalid control characters.");
      }
      return { name, value };
    });
}

export function headersToText(headers: HeaderDraft[]): string {
  return headers.map((header) => `${header.name}: ${header.value}`).join("\n");
}

export function getOrigin(url: string | null | undefined): string | null {
  if (!url) {
    return null;
  }

  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export function normalizeOrigins(input: string[] | string): string[] {
  const parts = Array.isArray(input)
    ? input
    : input
        .split(/\r?\n|,/u)
        .map((value) => value.trim())
        .filter(Boolean);

  const uniqueOrigins = new Set<string>();
  for (const part of parts) {
    try {
      uniqueOrigins.add(new URL(part).origin);
    } catch {
      continue;
    }
  }

  return Array.from(uniqueOrigins);
}

/** The origin of an http:// or https:// URL, or null for anything else. */
export function httpOrigin(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** Splits typed allowlist text into origins and the entries that are not valid origins. */
export function parseOriginList(input: string): { origins: string[]; invalid: string[] } {
  const origins = new Set<string>();
  const invalid: string[] = [];
  for (const part of input.split(/\r?\n|,/u).map((value) => value.trim()).filter(Boolean)) {
    const origin = httpOrigin(part);
    if (origin) {
      origins.add(origin);
    } else {
      invalid.push(part);
    }
  }

  return { origins: Array.from(origins), invalid };
}

/**
 * The site whose saved allowlist is on screen. The URL captured at arm time goes
 * stale when the armed tab navigates and after a detach, so the tab the panel
 * shows wins whenever it is the tab the list applies to.
 */
export function allowlistSiteOrigin(state: SessionState): string | null {
  const inSession = state.tabId !== null
    && state.debuggerStatus !== "idle" && state.debuggerStatus !== "detached";
  const shown = state.armTarget;
  if (inSession && shown.tabId !== state.tabId) {
    return httpOrigin(state.tabUrl);
  }
  if (shown.status === "ready" && httpOrigin(shown.origin)) {
    return shown.origin;
  }
  return inSession ? httpOrigin(state.tabUrl) : null;
}

/** A textarea reports every line break as LF, whatever the original text used. */
export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/gu, "\n");
}

/**
 * Spreads a compact one-line JSON body over several lines, so each field gets its own line.
 * It does so only when parsing and re-serializing gives back the exact text, so
 * no value, key or escape can change. Anything else comes back as it was.
 */
export function formatJsonBody({ kind, text }: Pick<EditableBody, "kind" | "text">): string {
  if (kind !== "json") return text;
  try {
    const value: unknown = JSON.parse(text);
    return JSON.stringify(value) === text ? JSON.stringify(value, null, 2) : text;
  } catch {
    return text;
  }
}

/** How many items stand the same at the start, and how many more at the end. */
function sameEnds(left: string | string[], right: string | string[]): [start: number, end: number] {
  const most = Math.min(left.length, right.length);
  let start = 0;
  while (start < most && left[start] === right[start]) start += 1;
  let end = 0;
  while (end < most - start && left[left.length - 1 - end] === right[right.length - 1 - end]) end += 1;
  return [start, end];
}

/**
 * What spreading adds: a line break with its indentation after an opening bracket or a comma and before a closing
 * bracket, and the space after a key. Only the last bracket has no indentation, so any other bare line break was typed.
 */
const SPREAD = /(?<=[{[,])\n {2,}|\n {2,}(?=[}\]])|\n(?=[}\]]\s*$)|(?<=\n *"(?:[^"\\]|\\.)*":) /gu;

/** Puts an edited draft of one-line JSON back on its line. The draft need not be valid JSON any more. */
function unspreadJson(draft: string, shown: string, original: string): string {
  // Letters that stand the same at both ends come from the original. Only the stretch between them is worked out.
  const [start, end] = sameEnds(shown, draft);
  const originalPlace = (shownPlace: number) => {
    let place = 0;
    for (let index = 0; index < shownPlace; index += 1) {
      if (shown[index] === original[place]) place += 1;
    }
    return place;
  };
  // A line break that is all that changed was typed.
  const stop = draft.length - end;
  const changed = draft.replace(SPREAD, (added, place: number) =>
    place >= start && place + added.length <= stop && added.length < stop - start ? "" : added);
  return original.slice(0, originalPlace(start))
    + changed.slice(start, changed.length - end)
    + original.slice(originalPlace(shown.length - end));
}

/** Gives every line of an edited draft its own line break back: CR, LF or CRLF. */
function restoreLineBreaks(draft: string, original: string): string {
  const breaks = original.match(/\r\n?|\n/gu) ?? [];
  const before = normalizeNewlines(original).split("\n");
  const after = draft.split("\n");
  // Lines that stand the same at both ends are counted from there. Between them, a line is found by its text
  // if it stands there only once, and otherwise by its number.
  const [start, end] = sameEnds(before, after);
  const changed = before.slice(start, before.length - end);
  const places = new Map<string, number>();
  changed.forEach((line, index) => places.set(line, places.has(line) ? -1 : start + index));

  const lastChanged = after.length - end - 1;
  let shift = 0;
  let lineBreak = "";
  return after.map((line, index) => {
    if (index === after.length - 1) return line;
    const above = lineBreak;
    const place = places.get(line) ?? -1;
    const moved = index >= start && index <= lastChanged && changed[index + shift - start] !== line;
    if (moved && place >= 0) shift = place - index;
    else if (index > lastChanged || (moved && index === lastChanged)) shift = before.length - after.length;
    lineBreak = breaks[Math.max(0, Math.min(index + shift, breaks.length - 1))] ?? "\n";
    // A bare CR above an empty line must not make one CRLF of the two line breaks.
    if (!line && above === "\r" && lineBreak === "\n") lineBreak = "\r\n";
    return line + lineBreak;
  }).join("");
}

/**
 * What an edited draft sends: the original with only the user's changes. The body editor shows every line
 * break as LF and one-line JSON spread over several lines, so both are taken back here.
 */
export function sentBody(draft: string, body: Pick<EditableBody, "kind" | "text">): string {
  const text = normalizeNewlines(draft);
  const shown = formatJsonBody(body);
  return shown === body.text ? restoreLineBreaks(text, body.text) : unspreadJson(text, shown, body.text);
}

/** A draft that would send exactly the original has not been edited. */
export function isBodyEdited(draft: string, body: Pick<EditableBody, "kind" | "text">): boolean {
  return sentBody(draft, body) !== body.text;
}

/** Header lists are equal when names (ignoring case), values and order all match. */
export function sameHeaders(left: HeaderDraft[], right: HeaderDraft[]): boolean {
  return left.length === right.length && left.every((header, index) =>
    header.name.trim().toLowerCase() === right[index].name.trim().toLowerCase()
    && trimValue(header.value) === trimValue(right[index].value));
}

export function requestPathLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}` || "/";
  } catch {
    return url;
  }
}
