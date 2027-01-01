# Security policy

## Reporting a vulnerability

Please do not put details of a security problem in a public issue. Use GitHub's private vulnerability reporting instead: open this repository's **Security and quality** tab and select **Report a vulnerability**, or go to the [report form](https://github.com/givtaj/stoplight/security/advisories/new).

In the report, put the Stoplight version (shown on the extension's Details page in `chrome://extensions` and in `manifest.json`), your Chrome version and the steps to reproduce.

You will get a reply within 7 days.

## Supported versions

Stoplight is a developer alpha. Only the latest release receives fixes.

## What the `debugger` permission lets Stoplight do

This section describes version 0.1.0-alpha.7 and later.

Stoplight's manifest requests three permissions: `debugger`, `sidePanel` and `storage`. It requests no host permissions, and neither `tabs` nor `activeTab`. It can still read tab addresses and titles, through `debugger` (see below).

`debugger` is the sensitive one. It gives the extension Chrome's Debugger API, which speaks the Chrome DevTools Protocol. From the code in `extension/src/background/`, Stoplight uses it to:

- call `chrome.debugger.getTargets()` while the side panel is open, before you arm any tab and after: when the panel asks for the current state, when you switch tabs, when an active tab's loading status changes, when you arm, and, in 0.1.0-alpha.7, for the title option below. Chrome returns the address and title of every open page and other debug target, including workers and other extensions' pages. Stoplight keeps those of the tab it shows or arms and drops the rest. It removes a user name or password from the address first;
- attach, only to a tab you arm, and to its cross-site frames and workers on Chrome 125 or newer (`Target.setAutoAttach` starts them paused, and `Runtime.runIfWaitingForDebugger` resumes them once interception is set up);
- enable the `Network` and `Fetch` domains (`Network.enable`, `Fetch.enable`). `Fetch` interception is limited to `XHR` and `Fetch` requests at the request stage. Request bodies in `Network` events are limited to 1 MB (`maxPostDataSize`), but Chrome does not apply that limit to forms;
- receive traffic before it checks your allowlist. `Network.enable` sends Stoplight events about every request in the armed tab, of every type, documents and images included. They carry each request's URL and headers, most request bodies, each reply's status and headers, connection details such as the server's IP address and certificate, and the messages of WebSockets and event streams. These can include cookies, passwords and personal data. For a request to an origin outside your allowlist, Stoplight keeps only request IDs from these events. It never keeps a reply's headers or a message. From the first release after 0.1.0-alpha.7, Stoplight also notices a page that reloads itself without end. For this, when a script loads a page of the armed page's own origin, it keeps the frame's ID, the page's URL, a count and the time in memory, until you detach at the latest. `Fetch.requestPaused` hands it the URL, headers and body (when Chrome includes it) of every `XHR` or `Fetch` request. Stoplight lets a request go at once unless its origin is on your allowlist, and keeps no URL, headers or body from it. From the first release after 0.1.0-alpha.7, it does the same with a read (`GET` or `HEAD`) to an allowlisted origin unless **Also hold reads (GET, HEAD)** is on. It still holds the CORS preflight of such a read. Until you change the allowlist for a site, it has only that site's own origin;
- hold requests to allowlisted origins, apart from the reads it lets go, and read their URL, method, headers and body (`Network.getRequestPostData` fetches a body that Chrome did not include), which can include cookies, authorization tokens and personal data;
- continue a held request (`Fetch.continueRequest`) unchanged or with the edits you made in the side panel;
- call `Fetch.getResponseBody` on a held request to check that the page has not cancelled it. No reply exists at that point. 0.1.0-alpha.7 also has an option for the TestYard demo. Only if you turn it on, Stoplight reads the JSON reply to the demo's POST (`Network.getResponseBody`) to show the saved title. Later versions do not have it;
- ask the tab's pages to bypass their service worker while armed (`Network.setBypassServiceWorker`). From the first release after 0.1.0-alpha.7, Stoplight takes this back when the page, or a frame in it, keeps reloading by itself.

The permission is much wider than this list. It lets an extension attach to any website tab without asking you again. Its commands include running script in a page and reading cookies and page content. Apart from reading that TestYard reply in 0.1.0-alpha.7, Stoplight sends none of those commands, though the request headers it reads can include cookies. A bug or a compromised build could use the permission for more.

What the extension does not do, from the same code and the manifest: it runs no code in pages, has no backend, telemetry or analytics, and makes no network requests of its own (its content security policy sets `connect-src 'self'`). Captured requests stay in the memory of the background worker and the open panel and are never written to extension storage.

`chrome.storage.session` holds a session summary:

- the tab ID, full URL (query string included) and title of the tab Stoplight last began arming, as read then. They are written before interception is set up, and stay after a failed arm and after **Detach**;
- the tab ID, full URL, title and origin of the tab the panel shows, armed or not, with its status, the reason for that status and how it was chosen;
- the origin allowlist, the debugger status and request phase, and whether requests are held;
- the last debugger error and the detach reason;
- the count of forwarded requests, the time of the last one and other timestamps.

`chrome.storage.local` holds preferences: the origin allowlists you saved, by site. From the first release after 0.1.0-alpha.7, it also holds whether **Also hold reads (GET, HEAD)** is on, once you have changed that setting. Chrome shows its debugger banner while a tab is armed, and **Detach** ends the session. See [Data handling](docs/privacy/data-handling.md) for more.

## Scope

In scope: the extension in `extension/`, the Rust crates in `crates/` and the practice page in `practice/`. Examples: a way to make Stoplight act on a tab you did not arm, to leak captured requests, to let a web page drive the debugger, or to run script through the extension pages.

Out of scope: problems in Chrome itself, and in other websites you debug with Stoplight.
