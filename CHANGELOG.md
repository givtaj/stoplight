# Changelog

All notable changes to this project should be recorded in this file.

The format is based on Keep a Changelog, adapted for the current pre-release phase.

## [Unreleased]

- Stoplight holds only writes by default. A `GET` or `HEAD` to an allowlisted origin goes out at once, unchanged, so the reads a page makes around a save no longer wait in the queue. Every other method is still held, including a CORS preflight (`OPTIONS`), so a read that needs a preflight is held at its `OPTIONS` request first. To hold reads too, turn on **Also hold reads (GET, HEAD)** at the bottom of the side panel. It is one setting for every site. It starts off, also after an update, and is saved with your allowlists. [Why is my request missing?](docs/request-support.md#why-is-my-request-missing)
- A request in the queue says **Edited**, in place of its body kind, when its draft differs from the original, so you see which drafts **Play All Originals** would discard. The Tab key now also reaches a body or headers that cannot be edited, so you can select and copy them.
- Each held request gets its own text fields. When the panel moves on to another request, the cursor is in no field until you put it there.
- A JSON body that arrives on one line is spread over several lines in the draft and after **Restore**, so each field gets its own line. **Compare** shows the original as it arrived. Stoplight spreads only a compact body it labels JSON, and only when no value, key or escape would change. A body you leave alone still goes out exactly as Chrome holds it. An edited body goes out without the line breaks and spaces that Stoplight added.
- An edited body keeps its line breaks. Until now, if a body used bare carriage returns (CR), as HL7 messages do, or a mix of line breaks, editing any part of it turned every line break into a line feed (LF).
- A header value whose letters the page did not send as UTF-8, such as `José Müller` in the headers of a plain `fetch()`, is shown as the page sent it. Chrome would change that value once a header is edited, so you can read the headers of such a request but not edit them. The body can be edited as before. Until now the panel showed the value with letters missing, and an edit to another header sent it that way. Not covered yet: requests from web workers, redirected `keepalive` requests, and cookies with such letters.
- A header value keeps a no-break space, a byte order mark, a form feed or a vertical tab at its start or end when you edit another header. Until now it lost them.
- The first walkthrough has a [practice page](https://stoplight-practice.givtaj.workers.dev/) of its own, with no login and no other site. It sends one note and shows the title it sent beside the title its server received. **Try an example edit** in the side panel links to it. [Try it with a note](README.md#try-it-with-a-note)
- The option **Show the saved title from TestYard’s POST reply** is gone. The practice page shows the title its server received, so the side panel no longer reads that reply.
- A request with a control character in a header value can be compared and edited. Until now Stoplight could not compare such a request and refused every edit, also one to the body alone.
- When Stoplight cannot save the origin allowlist, the side panel says why and the list stays as it was. Until now a failed save showed nothing, and the list that was not saved could still be used the next time you armed that site.
- The notice about requests sent without being held now counts each call on its own. It now reports most of the calls that it missed until now: those in a redirect chain and those that get no answer.
- When a page cancelled several requests right after it sent them, some stayed in the queue until you chose a Continue button, and now and then a single cancelled request stayed too. Nothing was sent. Now they leave the queue by themselves. Two kinds still stay: a request that one of the page's workers cancels, and a `keepalive` request, which Chrome keeps and can still send.

## [0.1.0-alpha.7] - 2026-12-12

Published on GitHub and the Chrome Web Store. [Release notes](docs/release/release-status.md#v010-alpha7)

- The side panel gives a held request more space and shows when Chrome has accepted it for forwarding. Both Continue actions stay visible when comparing a short note in a narrow panel.
- **Compare** shows the original body alongside the draft. **Restore** puts the original body back and keeps header edits. Each queued request has its own draft.

- Captured requests are no longer written to `chrome.storage.session`. Their URLs, headers and bodies stay in memory, and storage keeps only a short session summary that changes when the session status does. Large or many held requests no longer fail with "Session storage quota bytes exceeded" or slow the queue down.
- Requests made with `fetch()` are labelled **Fetch** in the queue. Chrome's interception reports them as XHR, so Stoplight now takes the type from Chrome's network log when it has it.
- Requests on pages controlled by a service worker, and requests from cross-site iframes on Chrome 125 or newer, are now held. While a tab is armed its pages bypass their service worker, as DevTools’ **Bypass for network** does. [Why is my request missing?](docs/request-support.md#why-is-my-request-missing)
- When an allowlisted Fetch or XHR call goes out without being held, the queue shows a notice with the count and the last request, instead of looking as if nothing happened.

## [0.1.0-alpha.6] - 2026-12-07

Published on GitHub and the Chrome Web Store. [Release notes](docs/release/release-status.md#v010-alpha6)

- **Continue Edited** replaces only what you changed. Headers and body bytes you left alone go out exactly as Chrome holds them, so a header edit no longer rewrites a CRLF, binary or multipart body, and no longer adds `Content-Length: 0` to a `GET`.
- Requests without a body are editable. Headers stay editable when the body is inspect-only. A body that is not valid UTF-8 is labelled binary and continues unchanged.
- A request the page cancels, for example by reloading, leaves the queue. **Play All Originals** carries on past one and reports it in plain words.
- A double click on a Continue button no longer sends the next request. An error stays on screen until your next action. An idle panel reconnects quietly after Chrome stops the background worker and keeps a click made in the meantime.
- The allowlist is saved for the site the panel names, including after the armed tab moves to another site and after **Detach**. Lines that are not valid origins are named, and nothing is saved until they are corrected.
- GraphQL, NDJSON, YAML and AWS JSON bodies are editable text.
- The [request support guide](docs/request-support.md) now lists two limits: requests on pages controlled by a service worker or inside cross-site iframes are not intercepted, and header edits do not survive a 307 or 308 redirect.
- Stoplight now requests three permissions: `debugger`, `sidePanel` and `storage`. Pages opened from a text-fragment link, or with a user name and password in the address, can be armed, and Stoplight no longer runs a script in the page to check its address.
- If a preview fails while Chrome holds a request, Stoplight keeps the request in the queue. Editing stays disabled, and **Continue Unchanged** sends the original.

## [0.1.0-alpha.5] - 2026-12-01

Published on the Chrome Web Store on 1 December. [Release verification](docs/release/release-status.md#chrome-web-store-alpha5)

- Arming the same tab again preserves its held requests and drafts. The panel shows **Armed** on that tab and **Switch to this tab** for a different target.
- The panel explains how switching, detaching or closing it affects held originals and drafts. When interception ends, it displays the reason. **Detach** stays beside the debugger status as the editor opens and closes.
- The Notes walkthrough guides the edited POST and the subsequent refresh GET. You can opt in to see the title returned by TestYard while the refresh is held. [Try it with a note](README.md#try-it-with-a-note)
- The [local order demo](demo/README.md) shows the original status beside the status received by the server. The [request support guide](docs/request-support.md) covers editable payloads, inspect-only traffic and an empty queue.

## [0.1.0-alpha.4] - 2026-11-28

### First Chrome Web Store release

- Stoplight now installs directly from the [Chrome Web Store](https://chromewebstore.google.com/detail/stoplight/hmiegichaapkmpplleopipdbpdfafhpk). In a fresh store installation, changing a note’s title in a paused request changed the title TestYard saved and displayed after reload. [Release notes and screenshots](docs/release/release-status.md#first-chrome-web-store-release)

- The target selector now follows tab changes only while a Stoplight panel is connected. The extension's content security policy restricts its own network connections to packaged resources.
- The side panel brings the held request, body editor and Continue actions together at narrow widths. Origin settings and raw headers expand on demand. Stoplight now has a matching panel and toolbar icon.
- Equal-length body replacements now read **Body edited**. An unavailable body preview has an explicit message in place of a blank editor.

## [0.1.0-alpha.2] - 2026-11-25

- The queue labels CORS preflight requests. The request detail shows the HTTP method Chrome is asking to send and explains when to choose **Continue Unchanged**.

## [0.1.0-alpha.1] - 2026-11-06

### First public developer alpha

- Ready-to-load Manifest V3 extension ZIP, source identity, SHA-256 checksum, license and dependency notices.
- Explicit website target and origin allowlist; pause Fetch/XHR, inspect requests, edit supported text and headers, continue originals or edits, release queued originals in FIFO order, and detach/re-arm.
- Original byte preservation for unchanged requests, multipart/file/binary inspect-only behavior, explicit unavailable/truncated capture state and safe empty textual edits.
- Session-generation and arrival-order guards, strict edit validation, storage/continuation failure recovery, reviewed target identity and duplicate-send protection.
- Updated Vite/Vitest dependency set with zero npm audit findings and an accurate Node build range.
- Clean-build verification, 24 Rust tests, 37 TypeScript tests and 36 browser acceptance cases without skips or retries. Native-profile acceptance and public acquisition are recorded in the [release receipt](docs/release/alpha.1-verification.md).
- Install, permissions, privacy, manual replacement/removal, feedback and alpha limitations documented.

## Development history

The initial implementation and earlier QA snapshots are recorded in [TASKLOG.md](TASKLOG.md) and the [historical QA package](docs/release/v0.1-qa-package.md). Results from those snapshots do not certify the selected alpha ZIP.
