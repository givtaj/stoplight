import type { EditableBody, HeaderDraft, SessionState } from "./types";

export function parseHeaderText(raw: string): HeaderDraft[] {
  if (raw.replace(/\r\n/gu, "\n").includes("\r")) {
    throw new Error("Header values cannot contain carriage returns.");
  }
  return raw
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const separatorIndex = line.indexOf(":");
      if (separatorIndex < 0) {
        throw new Error("Each header must use name: value on its own line.");
      }
      const name = line.slice(0, separatorIndex).trim();
      const value = line.slice(separatorIndex + 1).trim();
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

/**
 * The body editor reports every line break as LF and shows one-line JSON spread
 * over several lines. A draft that differs from the original only in those ways
 * has not been edited.
 */
export function isBodyEdited(draft: string, body: Pick<EditableBody, "kind" | "text">): boolean {
  const text = normalizeNewlines(draft);
  return text !== normalizeNewlines(body.text) && text !== formatJsonBody(body);
}

/** Gives an edited draft back the CRLF line breaks of an original that used only CRLF. */
export function restoreOriginalNewlines(draft: string, original: string): string {
  const usesOnlyCrlf = original.includes("\r\n") && !/\r(?!\n)|(?<!\r)\n/u.test(original);
  return usesOnlyCrlf ? normalizeNewlines(draft).replace(/\n/gu, "\r\n") : draft;
}

/** Header lists are equal when names (ignoring case), values and order all match. */
export function sameHeaders(left: HeaderDraft[], right: HeaderDraft[]): boolean {
  return left.length === right.length && left.every((header, index) =>
    header.name.trim().toLowerCase() === right[index].name.trim().toLowerCase()
    && header.value.trim() === right[index].value.trim());
}

export function requestPathLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}` || "/";
  } catch {
    return url;
  }
}
