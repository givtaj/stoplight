# Stoplight — Chrome request editor

For people who test a web app by hand and want to know what the server does when one request is changed.

[Website](https://stoplight.givtaj.workers.dev/) · [Case study](https://givtaj.github.io/projects/stoplight/)

Pause an outgoing Fetch or XHR write, such as a `POST`, in one Chrome tab. Inspect its headers and body in the side panel, edit a JSON field, and continue the request. Holding only writes is the default from the first release after 0.1.0-alpha.7. Versions up to 0.1.0-alpha.7 hold reads (`GET` and `HEAD`) too.

**[Add Stoplight to Chrome](https://chromewebstore.google.com/detail/stoplight/hmiegichaapkmpplleopipdbpdfafhpk)** · [Try it with a note](#try-it-with-a-note) · [Release notes](docs/release/release-status.md)

<picture>
  <source media="(max-width: 600px)" srcset="docs/screenshots/alpha.4/readme-demo-mobile.png">
  <img src="docs/screenshots/alpha.4/readme-demo.png" alt="The TestYard form says “Red light — original.” Stoplight holds the POST while its title is changed to “Green light — edited in Stoplight.” The edited title appears in TestYard after reload.">
</picture>

[Full screenshot of the paused edit](docs/screenshots/alpha.4/01-held-edit.jpg) · [Saved note after reload](docs/screenshots/alpha.4/02-after-reload.jpg)

Chrome shows a debugger notice when you arm a tab. Stoplight uses Chrome’s Debugger API to hold requests until you continue them or detach. It requests three permissions: `debugger`, `sidePanel` and `storage`. [Permissions](docs/store/chrome-web-store-copy.md#permission-explanation) · [Data handling](docs/privacy/data-handling.md)

## Try it with a note

1. Open the [practice page](https://stoplight-practice.givtaj.workers.dev/).
2. Open Stoplight from Chrome’s Extensions menu. Check that **Arm Target** shows the practice page, then choose **Arm Current Tab**.
3. On the page, choose **Add note**. Stoplight holds the outgoing `POST /api/notes`, and the page says that it is waiting.
4. In Stoplight’s **Body payload**, change only `Red light` to `Green light`. Choose **Continue Edited**.
5. The page shows both sides: it sent `Red light`, and the server received `Green light`.
6. Choose **Detach** beside the debugger status.

The pictures above show an [earlier run with alpha.4](docs/release/release-status.md#first-chrome-web-store-release) on another site, TestYard Notes.

To see both sides of an edit on your own machine, run the [local order demo](demo/README.md) and compare the form with the order the server received.

## Install the Developer Alpha

Use the GitHub prerelease for an unpacked installation with manual updates.

1. Download `stoplight-v0.1.0-alpha.7.zip` and `SHA256SUMS` from the [alpha.7 release assets](https://github.com/givtaj/stoplight/releases/tag/v0.1.0-alpha.7). The GitHub source archives are for building, not installing.
2. On macOS, run `shasum -a 256 -c SHA256SUMS` in the download directory and require an `OK` result before loading the extension.
3. Extract the ZIP into a permanent folder. No Rust, Node.js or npm is needed for this installation.
4. Open `chrome://extensions`, enable **Developer mode**, and choose **Load unpacked**.
5. Select the extracted folder containing `manifest.json`. Keep that folder in place while the extension is installed.
6. Confirm Stoplight displays `0.1.0-alpha.7` (numeric manifest version `0.1.0.7`). Pin Stoplight in Chrome's Extensions menu for easy access.

Chrome 118 is the minimum. Holding requests from cross-site frames requires Chrome 125 or newer. The [store-installed test](docs/release/release-status.md#first-chrome-web-store-release) records the Chrome version and operating system used for alpha.4. To reproduce the earlier alpha.2 tests, follow the same install steps with the [alpha.2 ZIP and checksum](https://github.com/givtaj/stoplight/releases/tag/v0.1.0-alpha.2).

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

## Usage

1. Open the page whose API traffic you want to inspect.
2. Open Stoplight from the toolbar action.
3. Review the arm target shown in the side panel.
4. Click Arm Current Tab.
5. Check the Origin allowlist, adding any separate API origins as described below, then trigger a Fetch or XHR write, such as a `POST`, from the page.
6. Select a request to inspect headers and body.
7. Edit the request if needed. Choose **Compare** to check the original body against your draft. **Restore** resets the body and keeps your header edits.
8. Use **Continue Unchanged**, **Continue Edited**, or **Play All Originals**.
9. Detach when you are done.

**Continue Unchanged** sends the selected original. **Continue Edited** sends the selected draft. **Play All Originals** sends every queued original in order and discards its draft.

An armed tab shows **Armed** and keeps its queue and drafts. Closing the panel clears the panel's drafts but keeps interception active. Reopen it to handle the queue. Choosing **Detach** or **Switch to this tab** ends interception on the previous tab, discards its drafts and can release held originals.

### Origin allowlist and missing requests

On first use for a website, Stoplight seeds the allowlist with the page's origin. Later sessions restore the allowlist saved for that website. If the page calls an API on another origin, add that API origin to the panel's **Origin allowlist** and click **Save Allowlist** before triggering the request again.

For example, a page at `https://app.example.com` calling `https://api.example.com/orders` needs the API origin in its allowlist:

```text
https://app.example.com
https://api.example.com
```

Enter one origin per line: scheme, hostname and port when non-default, without a path or query string. Matching is exact; wildcards and automatic subdomain matching are not supported. For local apps, `http://localhost:3000` and `http://localhost:8080` are different origins, as are `localhost` and `127.0.0.1`.

Chrome may send an `OPTIONS` request before a cross-origin API call. When the queue labels it **CORS preflight**, select it to see which method Chrome wants to send. Choose **Continue Unchanged**. If the server permits the method, look for the follow-up request in the queue and select it to inspect or edit its payload. From the first release after 0.1.0-alpha.7, a read (`GET` or `HEAD`) that needs a preflight is held at its `OPTIONS` request. If the server permits it, the read then goes out at once unless **Also hold reads (GET, HEAD)** is on.

If no request appears, confirm that the intended tab is armed, the actual API origin is listed, and the page triggers a new Fetch/XHR request after arming. From the first release after 0.1.0-alpha.7, reads (`GET` and `HEAD`) are not held unless **Also hold reads (GET, HEAD)** is on at the bottom of the side panel. Static images, scripts and stylesheets continue automatically. The [request support guide](docs/request-support.md) covers missing requests, editable payloads and inspect-only uploads.

## Unpacked Alpha Updates, Recovery and Removal

To update an unpacked installation, verify the new ZIP and extract it into a separate folder. Detach Stoplight, disable the old entry at `chrome://extensions`, and remove it. Fully quit and reopen Chrome with the same profile, then choose **Load unpacked** to install the new folder. Removing the old entry clears its preferences. Check the displayed version and re-enter any API origins you need before intercepting traffic again.

If Chrome reports “Debugger is not attached” after replacement, wait ten seconds, choose **Detach**, then **Arm Current Tab**. [Verified recovery](docs/release/alpha.2-verification.md#manual-replacement) To return to alpha.1, use the same clean-install steps with the verified [alpha.1 ZIP](https://github.com/givtaj/stoplight/releases/tag/v0.1.0-alpha.1). Disabling clears session data and retains origin preferences. Removing the extension clears its browser-local stored data. See [privacy and retention](docs/privacy/data-handling.md).

## Feedback

Report reproducible problems in [GitHub Issues](https://github.com/givtaj/stoplight/issues). Include the alpha version, Chrome/OS versions, expected and actual results, and a small synthetic example. Remove authorization headers, cookies, tokens, personal data and real request bodies from reports and screenshots.

For a security problem, do not open a public issue: report it privately, as [SECURITY.md](SECURITY.md) describes.

## v0.1 Limits

- Chrome-only, MV3-only.
- Single active tab only.
- Review the website target shown by the panel before arming. Known unsupported URLs are rejected before attachment. Stoplight reads the tab’s URL again after the requested attachment and before enabling interception, and does not arm the tab if the URL changed or Chrome does not report it.
- Manual interception only, with no presets or automation.
- Request editing is outgoing-only.
- Responses are not editable.
- Multipart bodies, bodies declared with nontext content types, bodies that are not valid UTF-8 and bodies Chrome cannot show in full are inspect-only: the body continues unchanged, and the request’s headers can still be edited. Chrome may omit captured binary/file body text. Without a content type, body classification uses text heuristics.
- While a tab is armed, its pages bypass their service worker, as DevTools’ **Bypass for network** does, so their Fetch and XHR calls can be held. A response the worker would have served from its cache comes from the server instead until you choose **Detach**. On Chrome 125 or newer, Stoplight can also hold requests from cross-site frames in the armed tab.
- Requests a service worker or shared worker sends on its own, and `navigator.sendBeacon` pings, are not held. When an allowlisted Fetch or XHR call that Stoplight would hold goes out without being held, the panel says so and names the last one, except for calls from dedicated workers and some calls that end without a response. Versions up to 0.1.0-alpha.7 also miss calls after some redirects and calls that end without a response. [Why is my request missing?](docs/request-support.md#why-is-my-request-missing)
- A header edit does not survive a 307 or 308 redirect. Chrome sends the redirected request with the page’s original headers. [What happens to held requests?](docs/request-support.md#what-happens-to-held-requests)
- Static assets are auto-continued and are not part of the paused queue in v0.1.
- A debugger detach ends the session and requires re-arming. Detach can release held requests unchanged; it is not a request-cancel action.
- DevTools behavior depends on Chrome: in the tested Chrome 156 session it coexisted with Stoplight and continuation still worked. If Chrome detaches the debugger, Stoplight displays the detached state.

## Release Workflow

Release acceptance is tracked in the [release status](docs/release/release-status.md) and [alpha pass/fail thresholds](docs/release/v0.1-qa-package.md#public-alpha-contract--2026-11-06).

For changes to permissions, tab observation, storage or forwarding, compare the affected data flows with the [Limited Use commitments](docs/privacy/data-handling.md#limited-use) and the Store disclosures. After building, run `npm run test:e2e -- data-use.spec.ts` from `extension/` to check storage, forwarding, connection restrictions and observation after panel closure. [Data-use tests](extension/tests/e2e/data-use.spec.ts)

The release build is source-driven:

- `extension/src/generated/stoplight_wasm/` is generated by `wasm-pack build` and is not committed.
- `extension/dist/` is generated by Vite and is not committed.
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
npx playwright install --no-shell chromium
npm run test:e2e
```

To build a release candidate, raise `version` and `version_name` in `extension/public/manifest.json`. When that is merged, run one command from the repository root:

```bash
git fetch origin --tags
python3 scripts/build-release.py origin/master
```

It takes a tag or a commit, clones it into a temporary folder, and builds and checks it there as listed above. It needs the exact tool versions written in [the script](scripts/build-release.py) and Rust's `rust-src` component, and stops if one is missing. For the browser tests it downloads Playwright's Chromium, about 200 MB the first time. If `CHROME_EXECUTABLE_PATH` names a Chromium that is there already, it uses that one and downloads none. The build receipt says which one ran. When every check has passed, `outputs/v<version_name>/` holds the four files of the GitHub release: the ZIP, `SHA256SUMS`, `build-receipt.json` and `package-receipt.json`. The command tags, uploads and publishes nothing, and a local build is not public-download verification.

## Questions and problems

[Open an issue on GitHub](https://github.com/givtaj/stoplight/issues/new). Everyone can read it, so leave out passwords and private data.

We read every message, but we can't promise an answer or a date.
