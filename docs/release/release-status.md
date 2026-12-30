# Stoplight releases

## v0.1.0-alpha.7

**v0.1.0-alpha.7 · 12 December 2026.** The redesigned panel keeps **Detach** pinned while you work. Choose **Compare** to check your draft against the captured body. **Restore** resets the body and keeps any header edits. **Continue Unchanged** sends the entire original request. **Forwarded** means Chrome accepted the command. Check the app or server for delivery.

Captured requests stay in memory. An armed tab bypasses its service worker until you detach. Chrome 125 or newer can also hold requests from cross-site frames. Earlier versions show a coverage notice. The three extension permissions are unchanged. The Chrome Web Store published alpha.7 on 13 December. [Request support](../request-support.md) · [Data handling](../privacy/data-handling.md) · [Release assets](https://github.com/givtaj/stoplight/releases/tag/v0.1.0-alpha.7)

## v0.1.0-alpha.6

**v0.1.0-alpha.6 · 7 December 2026.** **Continue Edited** now replaces only what you changed, so a header edit leaves the body bytes exactly as Chrome holds them. Requests without a body are editable, requests the page cancels leave the queue, and the allowlist is saved for the site the panel names. Stoplight requests three permissions instead of five. [Changelog](../../CHANGELOG.md)

This version is published as a GitHub prerelease with the ZIP built from the tagged source, its checksums and its build and package receipts. The Chrome Web Store also published alpha.6. [Release assets](https://github.com/givtaj/stoplight/releases/tag/v0.1.0-alpha.6)

The fixes came out of a code review of the alpha.6 candidate that reproduced each fault in a real browser against a local server. Before the two fix branches were merged, their combined source passed 106 unit tests and 73 browser cases on Chromium 145 on macOS. On Chrome 158 on Linux the bug-fix branch passed 68 of 69 browser cases and the permissions branch 49 of 50. The one failing case on Chrome 158 is the extension-reload case in `alpha-lifecycle.spec.ts`. It fails the same way without these changes. The cause is the test profile: Chrome 158 starts an unpacked extension again after a reload only while Developer mode is on, and the profile had it off. These checks used unpacked builds. The docked side panel was not automated.

Not fixed in this version: requests on pages controlled by a service worker or inside cross-site iframes are not intercepted, and header edits do not survive a 307 or 308 redirect. [Request support](../request-support.md)

## Chrome Web Store alpha.5

**v0.1.0-alpha.5 · 1 December 2026.** Arming the same tab again preserves its held request and edited draft. The panel explains what happens to held traffic when switching or detaching and guides the user through the Notes save and refresh. [Try it with a note](../../README.md#try-it-with-a-note)

The Store delivered extension version `0.1.0.5` from source commit `fed0cd7de1760cc8f9b14855004e1a3bf6bd9fc5`. The public CRX passed the recorded signature checks. Its 16 non-manifest upload files matched the candidate byte for byte. The Store added its update URL to the manifest and supplied verification metadata. [Public delivery receipt](alpha.5-public-delivery.json)

The extracted upload passed 46 browser cases on Chrome 145 and a 16-case repeat on Chrome 158. In the docked Chrome 158 check, the receiver saw zero POSTs while the edit was held, then one edited POST with HTTP 201. The saved title survived detach and reload. These checks used an unpacked installation of the upload ZIP.

## First Chrome Web Store release

**v0.1.0-alpha.4 · 28 November 2026.** Stoplight is now available from the Chrome Web Store. Choose **Add to Chrome**, open the side panel on a website, and arm the tab to pause its outgoing Fetch and XHR requests. [Install Stoplight](https://chromewebstore.google.com/detail/stoplight/hmiegichaapkmpplleopipdbpdfafhpk)

We tested the published extension in a fresh Chrome for Testing 158 profile on macOS. In TestYard Notes, the form still read **🔴 Red light — original** while Stoplight held the save request. We changed only the JSON title in the side panel, chose **Continue Edited**, and released the list refresh. The site displayed **🟢 Green light — edited in Stoplight** even after we detached Stoplight and reloaded the page. [Paused request](../screenshots/alpha.4/01-held-edit.jpg) · [Saved note after reload](../screenshots/alpha.4/02-after-reload.jpg)

## v0.1.0-alpha.2

The queue labels a browser’s CORS preflight and the detail panel names the HTTP method it wants to send. Choose **Continue Unchanged** to send the permission check. If the server allows the request, select it in the queue to inspect or edit its payload.

The distribution is an unpacked Chrome extension. Use the versioned ZIP and its checksum for a fresh installation or a manual update from alpha.1. [Release assets](https://github.com/givtaj/stoplight/releases/tag/v0.1.0-alpha.2) · [Install and update instructions](../../README.md#install-the-developer-alpha)

Published and publicly verified on 25 November 2026. The downloaded ZIP passed 18 browser checks and a fresh native installation on Chrome for Testing 145, macOS ARM64. PlayLab returned HTTP 201 with the edited title. [Alpha.2 verification](alpha.2-verification.md)

## v0.1.0-alpha.1

The first public alpha passed gates A1–A7 on November 6, 2026. Its ZIP, checksum, tagged source, browser checks and native-profile results are recorded in its release receipt. [Alpha.1 verification](alpha.1-verification.md) · [Public download and install results](alpha.1-public-delivery.json) · [Alpha acceptance criteria](v0.1-qa-package.md#public-alpha-contract--2026-11-06)
