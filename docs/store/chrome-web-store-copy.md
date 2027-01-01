# Chrome Web Store Copy

## Short Description

Pause, inspect, edit, and continue API requests from the current tab.

## Long Description

Stoplight is a Chrome MV3 extension for manual API request interception on one active tab at a time.

Use it when you want to pause matching XHR and fetch requests before they leave the browser, inspect the outgoing headers and body, make edits, and then continue a single request or release the whole queue in arrival order.

Stoplight is designed for hands-on API debugging rather than automated rewriting. It keeps the scope intentionally narrow:

- one active tab
- manual arm/detach flow
- request-stage interception only
- outgoing request editing only
- no response editing
- no saved presets or rewrite rules
- requests a service worker sends on its own are not held, and the panel says when an allowlisted request that Stoplight would hold went out without being held, except after some redirects or when the request ends without a response

The side panel shows the armed tab, the allowlist of origins that are eligible for interception, the Also hold reads (GET, HEAD) setting, the paused queue, and a per-request editor for headers and body text. Reads to those origins are held only while that setting is on. When you choose Play All, requests are released in the order they arrived.

## Feature Highlights

- Pause matching API requests before they are sent.
- Inspect the raw request metadata in a persistent side panel.
- Edit headers and textual bodies for supported request types.
- Continue one request or drain the queue with one action.
- Compare the original body with your draft and restore it without losing header edits.
- Keep captured requests in memory and save the session summary, origin preferences and the Also hold reads setting locally.

## Permission Explanation

Stoplight requests three permissions: `debugger`, `sidePanel` and `storage`. It does not request `tabs`, `activeTab` or any host permission.

### `debugger`

Stoplight uses the Chrome Debugger API to attach to the explicitly armed tab and control request interception through the DevTools Protocol `Fetch` and `Network` domains. It also reads the URL and title of the tab it is about to arm from the Debugger API’s list of open pages and other debug targets, including workers and other extensions’ pages (`chrome.debugger.getTargets()`). That lets the side panel show the website target, especially when the Stoplight panel itself has focus, and reject known unsupported Chrome pages and its own extension panel before attaching.

That permission is required because MV3 extensions cannot rely on blocking `webRequest` for this use case. The debugger permission lets Stoplight pause request-stage network traffic, inspect it, and continue it after edits are applied.

Stoplight attaches only to the single tab the user arms, and only after the user arms that target. Within that tab it asks pages to bypass their service worker until the session ends. From the first release after 0.1.0-alpha.7, it takes this back earlier when the page, or a frame in it, keeps reloading by itself. On Chrome 125 or newer it can also hold requests from cross-site frames. Chrome returns the list of open pages and other debug targets, including workers and other extensions’ pages, as a whole; Stoplight keeps the URL and title of the tab it is checking and discards the other entries without storing, showing or sending them. After the requested attachment and before interception is enabled, it reads that tab’s URL again and does not arm the tab if the URL changed or cannot be confirmed. Stoplight runs no code in the page and does not inspect other page content.

While a tab is armed, Chrome also hands Stoplight the tab’s other traffic, from every site in it: the contents of requests, the headers of replies, and the messages of WebSockets and event streams. Stoplight keeps only what it needs to manage the held requests and to say when one went out unheld. From the first release after 0.1.0-alpha.7, it also notices a page that reloads itself without end. For this, when a script loads a page of the armed page’s own origin, it keeps the frame’s ID, the page’s URL, a count and the time in memory, until you detach at the latest. It discards the rest without storing, showing or sending it.

In alpha.5 to alpha.7, selecting **Show the saved title from TestYard’s POST reply** during the Notes example allows Stoplight to read that creation response through the debugger. It displays the returned title in the panel for that session. Later versions do not have this option. [Data handling](../privacy/data-handling.md#network-behavior)

### `sidePanel`

Required to present the paused-request queue and request editor in a persistent side panel.

### `storage`

Saves a short session summary, per-origin preferences and, starting with the first release after alpha.7, the **Also hold reads (GET, HEAD)** setting. Captured requests and drafts stay in memory.

## Screenshot upload order

These English screenshots show the refreshed side panel in the local preview. Pair them with the build that includes this interface. Each file is a full-bleed 1280 × 800 PNG. [Chrome Web Store screenshot guidance](https://developer.chrome.com/docs/webstore/best-listing#screenshots)

1. [Pause and edit API requests](screenshots/01-edit-a-request.png) shows a held PATCH with an edited JSON body and the **Continue Edited** button.
2. [Arm one browser tab](screenshots/02-arm-a-tab.png) shows the target URL, origin allowlist and **Arm Current Tab** before attachment.
3. [Follow a CORS preflight](screenshots/03-handle-a-preflight.png) shows the OPTIONS request and the guidance for continuing to the POST.

The product views are crops of Chrome's native docked side panel. The Fieldwork Notes example used synthetic data and local servers.
