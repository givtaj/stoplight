# Privacy and Data Handling

## Summary

Stoplight is designed to keep its data handling local to the browser.

Where no version is named, this page describes version 0.1.0-alpha.7 and later. Versions up to 0.1.0-alpha.6 also kept captured requests in Chrome’s session storage. Versions up to 0.1.0-alpha.5 also ran a script in the armed page to read its address and title.

## Limited Use

Stoplight uses and transfers information received from Chrome APIs in accordance with the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies#user-data), including its [Limited Use requirements](https://developer.chrome.com/docs/webstore/program-policies/limited-use).

- Stoplight uses tab and request data solely to show the target tab and let the user pause, inspect, edit and continue its requests.
- In versions 0.1.0-alpha.5 to 0.1.0-alpha.7, you can also ask Stoplight to display the title TestYard returns when you save a practice note.
- Stoplight does not sell user data or share it with advertisers, data brokers or analytics services. Continuing a request delivers it to the destination the website originally requested.
- Stoplight does not use or transfer user data for credit scoring, creditworthiness or lending decisions.

These commitments also apply to information derived from tab or request data.

## Data Collected and Stored

Stoplight stores the following browser-local data:

- A summary of the armed tab session: its status, the armed tab and whether requests are held. The queue of paused requests is not stored.
- The URL and title of the tab the panel shows, and of the tab Stoplight last began arming. The latter stay after a failed arm and after **Detach**.
- The per-origin allowlist used to decide which requests should be paused.
- Starting with the first release after 0.1.0-alpha.7, whether **Also hold reads (GET, HEAD)** is on, once you have changed that setting. It applies to every site.
- Captured request URLs (including query strings), methods, headers and available request bodies needed to present the paused queue and continue requests. These may contain cookies, authorization tokens, personal data or other secrets from the website being debugged. They are kept only in the memory of Stoplight's background worker and the open panel, never written to extension storage.
- Session status, timestamps, forwarded-request counts and the latest error/detach reason.

## Data Location

- The session summary is stored in `chrome.storage.session`. Captured requests stay in memory.
- Lightweight preferences are stored in `chrome.storage.local`.
- The Rust/WASM code runs locally inside the extension bundle.

## Retention and Clearing

Captured requests leave memory when they are continued, when the page cancels them, on **Detach**, and when Chrome stops or restarts Stoplight's background worker. A restarted worker always detaches and starts with an empty queue, so there is nothing to restore. The stored session summary can retain tab URL/title, origin allowlist, counters and status metadata. A storage-write failure produces an error; the previous stored summary may remain. Disable or remove Stoplight, or restart Chrome, to clear session storage if normal clearing fails. Editor drafts live in the panel's memory, rather than the persistent origin preferences.

Chrome clears `storage.session` when the extension is disabled, reloaded or updated, and when the browser restarts. Origin allowlists in `storage.local` survive those actions. So does the **Also hold reads (GET, HEAD)** setting, starting with the first release after 0.1.0-alpha.7. Removing Stoplight clears its local extension storage. Clearing ordinary browsing history is not a reliable way to remove extension preferences. These storage lifetimes follow [Chrome's storage documentation](https://developer.chrome.com/docs/extensions/reference/api/storage#storage-areas); the release receipt records which lifecycle paths were exercised.

## Network Behavior

The extension has no backend.

The extension works by attaching to the active tab through Chrome's Debugger API and using the DevTools Protocol `Fetch` and `Network` domains to pause matching outgoing requests. Within the armed tab, it asks the tab’s pages to bypass their service worker. On Chrome 125 or newer it also attaches to frames from other sites in that tab. The same origin allowlist applies to their requests. Chrome ends both when the debugger detaches. It does not proxy traffic through an external server.

While a tab is armed, Chrome also tells Stoplight about the rest of that tab’s traffic, for every site in it: each request’s URL and headers, most request bodies (including forms you submit), each reply’s status and headers, connection details such as the server’s IP address and certificate, and the messages of WebSockets and event streams. These can include cookies, passwords and personal data. Stoplight keeps only request IDs and, for requests it should hold, the method, the URL and whether a service worker answered, so that it can tell you when one went out unheld. From the first release after 0.1.0-alpha.7, it also keeps any header value of such a request that is not valid UTF-8, so that the panel can show it as the page sent it. It keeps that value in memory only, at the latest until the request is answered or fails, or until you detach. It discards the rest without storing, showing or sending it.

In versions 0.1.0-alpha.5 to 0.1.0-alpha.7, the TestYard Notes walkthrough has an option that is off by default, **Show the saved title from TestYard’s POST reply**. Later versions do not have it. If you select it on the “Red light” request and choose **Continue Edited**, Stoplight reads the JSON creation response for that POST through Chrome’s debugger. It extracts the saved title for display in the panel. This check uses the website’s existing response and makes no additional network request. Stoplight processes the response in memory and clears the displayed title when you detach or close the panel.

Stoplight also reads tab URL and title metadata so the side panel can show the website target before arming and reject known unsupported pages such as `chrome://` URLs or Stoplight's own panel. Stoplight does not request the `tabs` or `activeTab` permission. It reads the URL and title from the list of open pages and other debug targets, including workers and other extensions’ pages, that Chrome’s Debugger API provides (`chrome.debugger.getTargets()`). Chrome returns that list as a whole; Stoplight keeps the URL and title of the tab it is checking and discards the other entries without storing, showing or sending them. A user name or password that is part of the URL is removed before the URL is shown or stored. After the requested debugger attachment and before interception is enabled, Stoplight reads the list again and does not arm the tab if its URL changed or cannot be confirmed. Stoplight runs no code in the page and does not inspect other page content.

Since version 0.1.0-alpha.4, closing the last connected panel ends observation of tab changes for the target selector. An already armed session can still hold requests until the user detaches. The alpha.3 package and public alpha.2 can also refresh the latest target URL and title in session storage when the panel is closed.

## Practice Page

The [practice page](https://stoplight-practice.givtaj.workers.dev/) for the first walkthrough is a site of the Stoplight project. When you add a note there, its server receives the request, returns the note’s title and stores nothing. The page’s code sets no cookie and uses no browser storage or analytics. Cloudflare hosts the page, so it also handles these requests, including your IP address, under its own privacy policy. The page’s [configuration](../../practice/wrangler.jsonc) turns off Workers Logs, the request logs that Cloudflare would otherwise store for the project.

## Data Sharing

The extension has no telemetry or external backend and does not send captured data to a separate service. Continuing a request sends it to its original destination, with edits only when explicitly requested. Play All sends originals. Detachment or browser cleanup may also let held original requests proceed; pausing is not cancellation. The destination website still handles requests according to its own behavior and privacy practices.

## User Control

Users can:

- detach the session at any time,
- review the website target before arming,
- clear the extension's stored browser data,
- remove the extension,
- and re-arm only the tab they want to inspect.

## v0.1 Scope Notes

- No account system.
- No cloud sync.
- No analytics pipeline.
- No remote storage of captured requests.
- No saved presets.
