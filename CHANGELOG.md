# Changelog

All notable changes to this project should be recorded in this file.

The format is based on Keep a Changelog, adapted for the current pre-release phase.

## [Unreleased]

- **Detach** stays beside the debugger status at the top of the panel when the request editor closes. You can click it and reload the website immediately.
- A guide in the side panel walks through an edited note and its list refresh. The [local order demo](demo/README.md) shows the original status beside the status the server received. The [request guide](docs/request-support.md) covers editable payloads, inspect-only traffic and an empty queue.
- During the Notes example you can ask Stoplight to display the saved title from TestYard’s creation response. The title stays visible while you release the list refresh.
- Arming an already armed tab preserves its held requests and unsent drafts. The panel shows **Armed** on that tab and **Switch to this tab** for another available target.
- The panel names the selected held request, explains the effects of switching, detaching, and closing the panel, and displays a plain-language reason when interception ends.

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
