# Security policy

## Reporting a vulnerability

Please do not put details of a security problem in a public issue. GitHub's private vulnerability reporting is not turned on for this repository, so use this route for now:

1. Open a public issue titled "Security contact request". Write no details in it.
2. The maintainer opens a draft security advisory and adds you to it, so the details stay private.
3. Put the Stoplight version (shown in the side panel and in `manifest.json`), your Chrome version and the steps to reproduce in the advisory.

Private vulnerability reporting may be turned on later. If it is, report through the **Security** tab instead.

## Supported versions

Stoplight is a developer alpha. Only the latest release receives fixes.

## What the `debugger` permission lets Stoplight do

Stoplight's manifest requests three permissions: `debugger`, `sidePanel` and `storage`. It requests no host permissions, and neither `tabs` nor `activeTab`.

`debugger` is the sensitive one. It gives the extension Chrome's Debugger API, which speaks the Chrome DevTools Protocol. From the code in `extension/src/background/controller.ts`, Stoplight uses it, only on a tab you arm, to:

- attach to that tab, and to its cross-site frames and workers on Chrome 125 or newer (it starts them paused, then resumes them once interception is set up);
- enable the `Network` and `Fetch` domains, with `Fetch` interception limited to `XHR` and `Fetch` requests at the request stage (Stoplight lets a request go at once unless its origin is on your allowlist);
- hold those requests and read their URL, method, headers and body (`Network.getRequestPostData` fetches a body that Chrome did not include), which can include cookies, authorization tokens and personal data;
- continue a held request unchanged or with the edits you made in the side panel;
- call `Fetch.getResponseBody` on a held request to check that the page has not cancelled it, and, only if you turn on the option, read the JSON reply to the TestYard demo's POST (`Network.getResponseBody`) to show the saved title;
- ask the tab's pages to bypass their service worker while armed.

Because of this permission, Chrome can give an extension that holds it control over a tab's network traffic and, through the same API, other debugging commands. Stoplight sends the commands listed above. The permission itself is not narrower than that: a bug or a compromised build could use it for more.

What Stoplight does not do, from the same code and the manifest: it runs no code in pages, has no backend, telemetry or analytics, and makes no network requests of its own (its content security policy sets `connect-src 'self'`). Captured requests stay in the memory of the background worker and the open panel and are never written to extension storage. `chrome.storage.session` holds a session summary and `chrome.storage.local` holds preferences such as the origin allowlist. Chrome shows its debugger banner while a tab is armed, and **Detach** ends the session. See [Data handling](docs/privacy/data-handling.md) for the full list.

## Scope

In scope: the extension in `extension/` and the Rust crates in `crates/`. Examples: a way to make Stoplight act on a tab you did not arm, to leak captured requests, to let a web page drive the debugger, or to run script through the extension pages.

Out of scope: problems in Chrome itself, and in the websites you debug with Stoplight.
