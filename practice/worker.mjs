// Answers POST /api/notes for the practice page: it returns the note's title and
// stores nothing. Cloudflare serves the files in public/ without running this script.
const MAX_BODY_BYTES = 4096;
const MAX_TITLE_LENGTH = 100;

export default {
  async fetch(request) {
    if (new URL(request.url).pathname !== "/api/notes") return reply(404, { error: "Not found." });
    if (request.method !== "POST") return reply(405, { error: "Only POST works here." }, { Allow: "POST" });

    let note;
    try {
      const body = await readBody(request);
      if (body === null) return reply(400, { error: "The body is larger than 4 KB." });
      note = JSON.parse(body);
    } catch {
      return reply(400, { error: "The body is not valid JSON. Check the quotes, commas and braces." });
    }
    const title = note?.title;
    if (typeof title !== "string" || title.length < 1 || title.length > MAX_TITLE_LENGTH) {
      return reply(400, { error: "The title must be text in quotes, 1 to 100 characters long." });
    }
    return reply(201, { title });
  },
};

function reply(status, data, headers) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });
}

// Stops at the limit, so a huge body is never taken in. Null means too large.
async function readBody(request) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) return null;
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}
