import type { RequestRecord } from "./types";

export const NOTES_EXAMPLE_PAGE = "https://stoplight-practice.givtaj.workers.dev/";
export const NOTES_EXAMPLE_API = "https://stoplight-practice.givtaj.workers.dev/api/notes";

export function isExampleNote(pageUrl: string | null, request: RequestRecord): boolean {
  if (pageUrl !== NOTES_EXAMPLE_PAGE || request.method !== "POST" || request.url !== NOTES_EXAMPLE_API
    || !request.body.editable || request.body.kind !== "json") {
    return false;
  }
  try {
    return JSON.parse(request.body.text)?.title === "Red light";
  } catch {
    return false;
  }
}
