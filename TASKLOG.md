# Task Log

Lightweight implementation tracker for the work defined in [PLAN.md](./PLAN.md).

## Working Notes

- Update this file as tasks move between sections.
- Keep the newest dated log entry at the top of the log.
- Use the changelog for notable project changes and this file for day-to-day implementation state.

## Current Snapshot

- Last updated on 1 December 2026.
- The first [Chrome Web Store release](docs/release/release-status.md#first-chrome-web-store-release) is live at `0.1.0-alpha.4`. A fresh store install passed the edited-note test on TestYard.
- [v0.1.0-alpha.2](https://github.com/givtaj/stoplight/releases/tag/v0.1.0-alpha.2) ships the CORS preflight label and follow-up method guidance. The public ZIP passed fresh installation, edited delivery on PlayLab, detach and removal. The receipt includes the verified upgrade and rollback procedure. [Alpha.2 verification](docs/release/alpha.2-verification.md)
- Other chats share this checkout; preserve unrelated local work and raw verification receipts.

## Done

- [x] Shipped alpha.2 and verified the public download and native side-panel workflow.
- [x] Published `v0.1.0-alpha.1` after A1–A6 passed, then verified anonymous public acquisition, 13 core cases and fresh native install/detach/uninstall under A7.


- [x] Rust workspace created with `crates/core` and `crates/wasm`.
- [x] Extension package scaffold created under `extension/`.
- [x] MV3 manifest baseline added with side panel, background worker, permissions, and WASM CSP.
- [x] Initial TS build/test scripts added for Vite, Vitest, and Playwright.
- [x] Tracking files created for changelog and task progress.
- [x] Rust request normalization, body decoding, diffing, and session reduction implemented.
- [x] Background debugger controller implemented for arm, queue, continue, detach, and allowlist flow.
- [x] Side panel UI implemented for queue inspection and request editing.
- [x] Local build and unit test paths verified.
- [x] Deterministic browser smoke verifies the unpacked extension loads and the side panel/background worker come up.
- [x] GitHub Actions CI added for Rust fmt/test and extension typecheck/unit/build.
- [x] Release-facing docs added for setup, usage, privacy, store copy, release status, and release QA.
- [x] Release proof reconciled to the current workspace on 2026-04-18 with local fmt/test/typecheck/Vitest/build results and the current Playwright smoke outcome.
- [x] Side panel now shows an explicit arm target, rejects Stoplight/internal pages before debugger attach, and requires the shown target ID when arming.
- [x] Request phase labels now distinguish waiting, held, edited-held, forwarded, detached, and error states without claiming durable receipt.
- [x] Browser E2E coverage now proves edited request forwarding, detach clearing a held request, FIFO Play All, and arming the shown website target while the extension panel has focus.
- [x] A local demo server and defense deck are available under `demo/` and `outputs/` for reviewer walkthroughs.

## In Progress

First-time tester feedback on the unpacked alpha.2 remains deferred.

## Next Up

- [ ] Broaden browser/OS coverage after the first developer alpha.
- [x] Prepare [Chrome Web Store screenshots](docs/store/chrome-web-store-copy.md#screenshot-upload-order) for the refreshed interface.
- [x] Build the [Chrome Web Store upload ZIP](outputs/chrome-web-store-draft/stoplight-v0.1.0-alpha.3.zip) and prepare the [listing fields, icon and screenshots](outputs/chrome-web-store-draft/listing/fields.json).
- [x] Publish the approved alpha.4 listing and verify installation from the Chrome Web Store.

## Log

### 2026-12-01 — Reload immediately after Detach

- Two of three fresh-profile trials on the public Notes site reproduced the timeout. Releasing the refresh GET collapsed the editor and moved **Detach** out from under the pointer. The reload completed, but Stoplight was still attached and held the new page’s health and notes requests.
- Moved **Detach** and its held-request warning into the pinned panel header. The [browser regression](extension/tests/e2e/alpha-core.spec.ts) holds the pointer at the same viewport coordinates across the editor collapse, clicks, and immediately reloads. A second case detaches while the refresh GET is still held.
- With the fix, all three new public-site trials hit **Detach** in the same position in the 360 × 785 docked panel. Reload started within 0–6 ms of the click, and all three pages showed one saved **Green light** note. Ten more fresh profiles passed against the local receiver, five with the GET released and five with it still held.

### 2026-12-01 — First edit and receiver confirmation

- A fresh-profile run of the public Notes example exposed two sticking points. The held POST suggested sending the original, and the refresh GET replaced the editor before the user could see which title was saved. The local build now guides the title edit and offers an optional read of the POST’s creation response.
- In a 360 × 785 native Chrome side panel, TestYard’s HTTP 201 reply confirmed **Green light** while the GET was still held. An immediate reload check timed out, then reopening TestYard in the same profile showed one saved **Green light** note. The initial browser regression checked a title normalized by the receiver and waited for confirmed detach before reload.
- Added the Notes walkthrough to the side panel and separate-origin guidance to the empty queue. The README now leads into everyday usage and a [request support guide](docs/request-support.md) before developer installation details.
- In the [local order demo](demo/README.md), Chrome held the POST with zero server receipts. After **Continue Edited**, the server recorded one order with the edited status and the page showed both values. The demo fit a 360-pixel viewport without horizontal scrolling.
- The initial walkthrough passed 25 Rust tests, 47 extension unit tests and 45 browser tests. After adding the optional saved-title check, the production build, TypeScript check, all 66 extension unit tests and all 45 browser tests passed.

### 2026-11-30 — Session controls and first-run guidance

- Fixed repeat Arm in the panel and controller. A local Chrome receiver observed zero deliveries after the second click with a draft held, then received the edited payload exactly once after **Continue Edited**. [Regression test](extension/tests/e2e/stoplight.spec.ts)
- Updated guidance for switching, closing the panel, and detaching. In the local Notes walkthrough, the panel identified the held refresh GET and the edited title persisted after detach and reload. [Walkthrough test](extension/tests/e2e/alpha-core.spec.ts)
- All 25 Rust tests, 47 extension unit tests, and 45 browser tests passed. A separate 360-pixel docked-panel check in Chrome for Testing 158 confirmed that a second Arm click preserved the draft and the synthetic receiver got zero POSTs for 750 ms, then one edited POST after explicit continuation.

### 2026-11-28 — First Chrome Web Store release

- Published the approved alpha.4 package manually. The public listing displayed `0.1.0-alpha.4` and **Add to Chrome**. Verified an edited note persisted after reloading TestYard with Stoplight detached. [Store release and test evidence](docs/release/release-status.md#first-chrome-web-store-release)
- The uploaded ZIP (`0.1.0.4` in the manifest) came from source commit `dce6ab14e6edba0de3e31efb56585c2222717855`. Its SHA-256 was `ca93707363337557cce83086879c95b05e5c444f8b8169ae05a156c7612d13c7`.

### 2026-11-25 — Store candidate packaged

- Packaged the refreshed interface from isolated source snapshot `9be6a0c`. Verified the archive checksum, all 17 file hashes, the listing icon and the three ordered screenshots. [Package receipt](outputs/chrome-web-store-draft/package-receipt.json)
- The extracted ZIP passed all 38 browser tests. The local fixture received the edited PATCH, the OPTIONS preflight and the follow-up POST from Chrome's docked side panel. [Verification receipt](outputs/chrome-web-store-draft/verification.json)

### 2026-11-25 — Chrome Web Store screenshots

- Captured the native panel while reviewing a tab, editing a held PATCH and handling an OPTIONS preflight. The local fixture received the edited PATCH and the subsequent cross-origin POST. [Store images and listing order](docs/store/chrome-web-store-copy.md#screenshot-upload-order)

### 2026-11-25 — Side-panel visual refresh

- At a 400 × 800 panel size, the first held request moved from y=1162 to y=326. The body editor and both Continue controls now fit in view. Checked keyboard access to the queue, raw headers and origin settings, and confirmed delivery of an edited request after a CORS preflight.
- In Chrome for Testing's native 360 × 709 side panel on macOS, both Continue buttons were fully visible without scrolling. The local fixture received the edited POST and detaching cleared the queue.
- The production build, typecheck, 25 Rust tests, 37 extension unit tests and 38 browser cases passed. The reload test now waits for Chrome to expose the worker before observing its replacement. It passed three additional runs in separate profiles.

### 2026-11-25 — Alpha.2 published

- Tagged the compiled release source at `aad11a9`. All 37 candidate browser cases, the 17-case repeat and 18 public ZIP checks passed. Verified same-profile upgrade and rollback, and recorded the workaround for rapid replacement. [Release verification](docs/release/alpha.2-verification.md)

### 2026-11-06 — Public alpha delivered

- Published `v0.1.0-alpha.1` as a GitHub prerelease at tag source `0f18890`; final CI passed and all 32 build/package inputs matched compiled source `48c3d6f`.
- Attached the approved ZIP, SHA256SUMS, package receipt and source-equivalence receipt. The release tag and artifact bytes remain unchanged.
- A7 passed: anonymous public acquisition/hash/source identity, 13 core cases on the downloaded ZIP, and a fresh native profile with exact server delivery, detach, uninstall and bounded shutdown. Final receipt records limitations and separates local build/native evidence from public delivery.


### 2026-11-06 — Prepublication GO

- First native Chrome 156 and independent Chrome for Testing 145 fresh-profile acceptance passed on the same ZIP, alongside the 36-case matrix and 13-case independent core repeat. The second profile also completed native removal and bounded shutdown.
- Coordinator records A1–A6 GO under the maintainer’s authorization. Final tag build/package-input equality and hosted CI are checked before publishing; A7 remains pending actual public acquisition and fresh installation.


### 2026-11-06 — Frozen alpha verification

- Compiled source `48c3d6f` passed independent cold-build checks: 24 Rust tests, 37 TypeScript tests, typecheck, production build and zero npm audit findings. Hosted CI passed for that exact revision.
- Packaged `stoplight-v0.1.0-alpha.1.zip`, SHA-256 `0fdd1f12e99a0c6b62df3cf6481c7c25039c124f033dae4a9ce2e2d130f49405`. Independent extraction/inventory checks passed.
- All 36 final browser cases passed with no skips, failures or retries. Three reviewed test-harness corrections were committed separately as `34b0e88`; no runtime or build/package input changed. Native and public-delivery outcomes are recorded in the selected release receipt.


### 2026-11-06 — Public alpha completion

- Maintainer authorized coordination of both active chats, closing the remaining alpha gates, and publishing after they pass.
- Implementation lane prepared capture provenance, FIFO and session-generation guards, persistence-failure recovery, reviewed arm-target identity, strict edit validation and 35 browser scenarios. Fast checks passed 24 Rust and 37 TypeScript tests; the expanded browser matrix awaits the frozen ZIP.
- Dependency lane updated Vite/Vitest/transitives with zero npm audit findings and validated installation/typecheck/unit/build on Node 20.19.0. Final clean-source validation is still required.
- Release lane added alpha manifest identity, install/update/privacy documentation, dependency notices and packaging bound to a source/build inventory. Synthetic packaging checks reject changed assets, missing chunks and wrong source identity.
- Raw local evidence and unrelated presentation output remain outside the publication set. Public release remains conditional on A1–A7; no alpha has been published at this checkpoint.

### 2026-11-06

- Reviewed the two release-related chats and existing source/QA evidence. Defined A1–A7 and browser scenarios B1–B10 in the existing QA package, keeping historical results separate from current candidate approval.
- Set zero-tolerance gates for request corruption, wrong-target interception, unintended disclosure, failed install/core behavior, duplicate sends and unrecoverable held requests. Allowed documented manual edge-case proof for alpha.
- Maintainer selected public repository plus prebuilt ZIP. Created public `givtaj/stoplight` via `gh` and added `origin`; source publication and alpha delivery remain pending.
- Deferred store approval, marketing screenshots and broader platform coverage. No implementation change, test run, source push or release publication was performed by this threshold-setting task.

### 2026-10-09

- Re-ran release-relevant automated checks: `cargo fmt --all --check`, `cargo test --workspace --locked`, `npm run typecheck`, `npm test`, `npm run build`, and `npm run test:e2e`.
- Recorded the current browser automation result as Playwright `5 passed, 2 skipped`, with passing proof for smoke, explicit website target arming while the panel is active, edited JSON forwarding, detach clearing a held request, and FIFO Play All.
- Added explicit arm-target state and request-phase state across the shared TypeScript model, Rust reducer, controller, and side panel UI.
- Added the `tabs` permission so Stoplight can show and validate the intended website target before arming when the extension panel has focus.
- Created a local defense deck and preserved the existing local demo server for manual reviewer walkthroughs.

### 2026-04-18

- Re-ran the release-relevant automated checks: `cargo fmt --all --check`, `cargo test --workspace --locked`, `npm run typecheck`, `npm test`, `npm run build`, and `npm run test:e2e`.
- Recorded the current browser automation ceiling as Playwright `1 passed, 2 skipped`, which closes smoke coverage but not the release flow.
- Confirmed that no manual Chrome acceptance note or screenshot files are present in the workspace, and updated the release proof to match.

### 2026-04-11

- Reconciled the release checklists with the current repo truth.
- Marked CI and release-facing documentation as complete.
- Kept browser release-flow E2E, manual Chrome acceptance, and screenshots open because they still require browser evidence.

### 2026-03-25

- Initialized `CHANGELOG.md` and `TASKLOG.md`.
- Captured current scaffold state from `PLAN.md`, workspace manifests, and extension manifest.
- Set up a simple split between notable changes (`CHANGELOG.md`) and active implementation tracking (`TASKLOG.md`).

### 2026-04-04

- Refreshed the tracker to match the current implementation state.
- Added release-facing documentation for setup, usage, privacy, and Chrome Web Store copy.
- Documented the generated WASM and extension bundle workflow as build artifacts.
- Recorded the deterministic browser smoke coverage and the remaining manual Chrome validation path for v0.1.
