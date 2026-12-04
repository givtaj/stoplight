import type { RequestRecord } from "./types";

export const NOTES_EXAMPLE_PAGE = "https://testyard.onrender.com/practice/notes";
export const NOTES_EXAMPLE_API = "https://testyard.onrender.com/api/notes";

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
