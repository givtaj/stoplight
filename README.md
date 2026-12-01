# Stoplight

Stoplight lets you pause an outgoing API request in a Chrome tab, inspect its headers and body, and choose what the website sends.

🚦 **[Add Stoplight to Chrome](https://chromewebstore.google.com/detail/stoplight/hmiegichaapkmpplleopipdbpdfafhpk)** · [First Chrome Web Store release, v0.1.0-alpha.4](docs/release/release-status.md#first-chrome-web-store-release)

Chrome shows a debugger notice when you arm a tab. Stoplight uses Chrome’s Debugger API to hold requests until you continue them or detach. [Permissions](docs/store/chrome-web-store-copy.md#permission-explanation) · [Data handling](docs/privacy/data-handling.md)

## Try it with a note

Make the website save **Green light** even though you typed **Red light**. This exercise runs in Chrome with the store extension. If you have the repository and Node.js, you can also try the [local order demo](demo/README.md) and watch the server receive your edit.

1. Open [TestYard Notes](https://testyard.onrender.com/practice/notes) and choose **Quick login (demo account)** if prompted.
2. Open Stoplight from Chrome’s Extensions menu. Check that **Arm Target** shows TestYard, then choose **Arm Current Tab**.
3. Enter `Red light` in the website’s **Title** field and choose **Add note**. Stoplight holds the outgoing `POST /api/notes`.
4. With the POST selected in Stoplight, change only the JSON `title` to `Green light` and choose **Continue Edited**. The page's title field can still show `Red light` while it waits for its list to refresh.
5. The site requests its list with `GET /api/notes`. Stoplight selects this request automatically if it is next in the queue. Choose **Continue Unchanged** for that GET. The site now shows the **Green light** note.
6. Choose **Detach** and reload TestYard. The saved note still reads **Green light**. [Held request screenshot](docs/screenshots/alpha.4/01-held-edit.jpg) · [Saved note after reload](docs/screenshots/alpha.4/02-after-reload.jpg)

**Using a local build?** At step 4, select **Show the saved title from TestYard’s POST reply** before **Continue Edited**. You can read the title returned by TestYard in the panel while the refresh GET is still held.

## Usage

Open Stoplight on the page you want to inspect. Review the URL under **Arm target**, choose **Arm Current Tab**, and trigger a new Fetch or XHR request on the page. Select a held request to inspect its headers and body.

- **Continue Edited** sends the selected draft. Check the result on the website or at the receiving server.
- **Continue Unchanged** sends the selected original. **Play All Originals** sends every queued original in order and discards its draft.
- **Detach** ends interception. Detaching or switching to a different tab discards drafts and can release held originals. Closing the panel leaves interception active and clears the panel’s drafts.

### Origin allowlist and missing requests

A new site starts with its page origin on the allowlist. If the API uses another origin, add its scheme, hostname and port under **Origin allowlist**, choose **Save Allowlist**, then repeat the action. If Chrome pauses a **CORS preflight**, choose **Continue Unchanged** and look for the actual request. [Troubleshoot a missing request](docs/request-support.md#why-is-my-request-missing)

## v0.1 Limits

See [Which requests can I edit?](docs/request-support.md) for a request-by-request guide with examples for editable text, inspect-only uploads and traffic that passes through.

- Chrome-only, MV3-only.
- Single active tab only.
- Review the website target shown by the panel before arming. Known unsupported URLs are rejected before attachment. If Chrome initially hides the URL, Stoplight validates it after the requested attachment and before enabling interception.
- Manual interception only, with no presets or automation.
- Request editing is outgoing-only.
- Responses are not editable.
- A debugger detach ends the session and requires re-arming. Detach can release held requests unchanged; it is not a request-cancel action.
- DevTools behavior depends on Chrome: in the tested Chrome 156 session it coexisted with Stoplight and continuation still worked. If Chrome detaches the debugger, Stoplight displays the detached state.

## Feedback

Report reproducible problems in [GitHub Issues](https://github.com/givtaj/stoplight/issues). Include the alpha version, Chrome/OS versions, expected and actual results, and a small synthetic example. Remove authorization headers, cookies, tokens, personal data and real request bodies from reports and screenshots.

## Install the Developer Alpha

For the older unpacked developer alpha, use the [v0.1.0-alpha.2 GitHub release](https://github.com/givtaj/stoplight/releases/tag/v0.1.0-alpha.2). This ZIP uses manual updates.

1. Download `stoplight-v0.1.0-alpha.2.zip` and `SHA256SUMS` from the release's **Assets**. The GitHub source archives are for building, not installing.
2. On macOS, run `shasum -a 256 -c SHA256SUMS` in the download directory and require an `OK` result before loading the extension.
3. Extract the ZIP into a permanent folder. No Rust, Node.js or npm is needed for this installation.
4. Open `chrome://extensions`, enable **Developer mode**, and choose **Load unpacked**.
5. Select the extracted folder containing `manifest.json`. Keep that folder in place while the extension is installed.
6. Confirm Stoplight displays `0.1.0-alpha.2` (numeric manifest version `0.1.0.2`). Pin Stoplight in Chrome's Extensions menu for easy access.

The release receipt records the tested Chrome version and operating system. Chrome 118 is the API minimum; other versions and operating systems are unverified unless listed in that receipt.

## Build Prerequisites

- Chrome 118 or newer.
- Rust stable with the `wasm32-unknown-unknown` target available.
- Node.js `^20.19.0 || ^22.12.0 || >=24.0.0` with npm. Node 21 and 23 are outside the supported build range; the release receipt records the versions actually tested.
- `wasm-pack` available on `PATH`.

## Build

The Manifest V3 extension uses a TypeScript shell for Chrome APIs and the UI, with a Rust/WASM core for request normalization, body handling, diffing, and session-state reduction.

From the repository root:

```bash
rustup target add wasm32-unknown-unknown
cargo test --workspace --locked
cd extension
npm ci
npm run build
```

`npm run build` regenerates the Rust/WASM package into `extension/src/generated/stoplight_wasm/` and then bundles the extension into `extension/dist/`.

The release workflow treats both `extension/src/generated/stoplight_wasm/` and `extension/dist/` as build artifacts.

## Install a Local Build

1. Build the extension with `npm run build`.
2. Open `chrome://extensions`.
3. Enable Developer mode.
4. Click Load unpacked.
5. Select `extension/dist/`.

## Unpacked Alpha Updates, Recovery and Removal

To move from alpha.1 to alpha.2, verify the new ZIP and extract it into a separate folder. Detach Stoplight, disable the old entry at `chrome://extensions`, and remove it. Fully quit and reopen Chrome with the same profile, then choose **Load unpacked** to install the new folder. Removing the old entry clears its preferences. Check the displayed version and re-enter any API origins you need before intercepting traffic again.

If Chrome reports “Debugger is not attached” after replacement, wait ten seconds, choose **Detach**, then **Arm Current Tab**. [Verified recovery](docs/release/alpha.2-verification.md#manual-replacement) To return to alpha.1, use the same clean-install steps with the verified [alpha.1 ZIP](https://github.com/givtaj/stoplight/releases/tag/v0.1.0-alpha.1). Disabling clears session data and retains origin preferences. Removing the extension clears its browser-local stored data. See [privacy and retention](docs/privacy/data-handling.md).

## Release Workflow

Release acceptance is tracked in the [release status](docs/release/release-status.md) and [alpha pass/fail thresholds](docs/release/v0.1-qa-package.md#public-alpha-contract--2026-11-06).

When changing Chrome permissions, tab observation, request forwarding, storage, network access or a dependency that handles user data, review the change against the [Limited Use commitments](docs/privacy/data-handling.md#limited-use). Identify what data it reads, when it reads it, where it goes and when it is cleared. Keep captured traffic out of telemetry, support logs, advertising, profiling and credit or lending decisions.

After building the candidate, run `npm run test:e2e -- data-use.spec.ts` from `extension/`. These [browser tests](extension/tests/e2e/data-use.spec.ts) cover storage, forwarding, connection restrictions and tab observation after the panel closes. Before certifying a release, compare the candidate's behavior with the public privacy policy and the disclosures on the Chrome Web Store Privacy tab.

The release build is source-driven:

- `extension/src/generated/stoplight_wasm/` is generated by `wasm-pack build` and is not committed.
- `extension/dist/` is generated by Vite and is not committed.
- A release candidate should be produced from a clean checkout by running `cd extension && npm run build`.
- The unpacked extension to load in Chrome is the generated `extension/dist/` directory.
- The [alpha.2 verification receipt](docs/release/alpha.2-verification.md) identifies the selected source, ZIP, browser results, native-profile checks and public-delivery decision. Historical candidates are recorded separately in the QA package.

For local verification, use:

```bash
cargo fmt --all --check
cargo test --workspace --locked
cd extension
npm ci
npm run typecheck
npm test
npm run build
npm run test:e2e
```

After the source is committed and the clean candidate is built, package that candidate with `python3 scripts/package-release.py --dist /absolute/path/to/candidate/extension/dist --build-receipt /absolute/path/to/build-receipt.json --output /absolute/path/to/release-output`. The trusted build receipt must record `source_commit`, `source_tree` and `dist_files` (relative paths mapped to SHA-256) from the clean build. Packaging checks that identity/inventory before recording the ZIP checksum. A local build is not public-download verification.
