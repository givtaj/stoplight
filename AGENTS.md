# AGENTS.md

Stoplight is a Chrome extension that pauses, inspects, edits and continues a tab's Fetch and XHR requests. The extension is TypeScript (Vite, Vitest, Playwright) in `extension/`. The core logic is Rust in `crates/core`, compiled to WebAssembly by `crates/wasm`.

## Layout

- `extension/src/background/`: service worker and the controller that drives Chrome's Debugger API.
- `extension/src/sidepanel/`: the side panel UI.
- `extension/public/manifest.json`: the extension manifest.
- `crates/core`, `crates/wasm`: Rust workspace (`Cargo.toml` at the root).
- `docs/`: release, privacy and store notes.

## Commands

Rust, from the repository root (CI runs these):

- `cargo fmt --all --check`
- `cargo test --workspace --locked`

Extension, from `extension/` (Node `^20.19.0 || ^22.12.0 || >=24.0.0`; CI uses 22):

- `npm ci`: install dependencies.
- `npm run typecheck`: `tsc --noEmit`.
- `npm test`: unit tests (`vitest run`).
- `npm run wasm`: build the WASM package with `wasm-pack` (needs the `wasm32-unknown-unknown` Rust target).
- `npm run build`: runs `npm run wasm`, then `vite build`.
- `npm run dev`: `vite build --watch`.
- `npm run test:e2e`: Playwright browser tests. They need a built extension and a headed Chromium (on Linux CI: `npx playwright install --with-deps --no-shell chromium`, then `xvfb-run -a npm run test:e2e`).

To run one unit test file, use `npx vitest run src/background/controller.test.ts`. To run one Rust test, use `cargo test -p <crate> <name>`.

## Conventions

- Keep the manifest permissions at `debugger`, `sidePanel` and `storage`. Adding one needs a matching update to `SECURITY.md`, `docs/privacy/data-handling.md` and the store copy.
- Captured requests may hold secrets. Keep them in memory only, never in extension storage, logs or test fixtures.
- Report security problems as `SECURITY.md` describes, and put no details in public issues.
