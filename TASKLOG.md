# Task Log

Lightweight implementation tracker for the work defined in [PLAN.md](./PLAN.md).

## Working Notes

- Update this file as tasks move between sections.
- Keep the newest dated log entry at the top of the log.
- Use the changelog for notable project changes and this file for day-to-day implementation state.

## Current Snapshot

- Last updated on 3 December 2026.
- The [Chrome Web Store](https://chromewebstore.google.com/detail/stoplight/hmiegichaapkmpplleopipdbpdfafhpk) published `0.1.0-alpha.5` on 1 December. Its signed public package matched the tested upload after accounting for Store metadata. [Alpha.5 verification](docs/release/release-status.md#chrome-web-store-alpha5) · [Earlier alpha.4 Store-installed walkthrough](docs/release/release-status.md#first-chrome-web-store-release)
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
- [x] A local demo server is available under `demo/` for reviewer walkthroughs. The earlier defense deck was removed from the repository.

## In Progress

Alpha.2 release verification is complete. First-time human pilot feedback remains open.

## Next Up

- [ ] Broaden browser/OS coverage after the first developer alpha.
- [x] Publish the approved alpha.4 listing and verify installation from the Chrome Web Store.

## Log

### 2026-12-01 — Alpha.5 shipped on the Chrome Web Store

- The uploaded ZIP (manifest `0.1.0.5`) came from source `fed0cd7de1760cc8f9b14855004e1a3bf6bd9fc5`. Its SHA-256 was `860b6b2187f8f10ee1880500997d7f9b64379f34a2943b17c64048bc090bf821`. After publication, an anonymous download returned the signed alpha.5 package. All 16 non-manifest upload files matched exactly. The Store added its update URL to the manifest and supplied verification metadata.
- The extracted upload passed 46 browser cases on Chrome 145 and a 16-case repeat on Chrome 158. In the docked panel, the receiver confirmed the edited POST while its refresh GET was held. The Notes page still showed the saved title after **Detach** and reload. These checks used the unpacked upload. A fresh alpha.5 installation through the Store UI remains unverified. [Notes and reload tests](extension/tests/e2e/alpha-core.spec.ts)

### 2026-11-30 — Repeat Arm and session controls

- With a draft held in Chrome 158, clicking **Arm** a second time preserved the draft and the receiver counted zero deliveries for 750 ms. **Continue Edited** then sent one edited POST. Updated the panel guidance for switching tabs, detaching and closing the panel. [Session regression tests](extension/tests/e2e/stoplight.spec.ts)

### 2026-11-28 — First Chrome Web Store release

- Published the approved alpha.4 package manually. The public listing displayed `0.1.0-alpha.4` and **Add to Chrome**. Verified an edited note persisted after reloading TestYard with Stoplight detached. [Store release and test evidence](docs/release/release-status.md#first-chrome-web-store-release)
- The uploaded ZIP (`0.1.0.4` in the manifest) came from source commit `dce6ab14e6edba0de3e31efb56585c2222717855`. Its SHA-256 was `ca93707363337557cce83086879c95b05e5c444f8b8169ae05a156c7612d13c7`.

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
