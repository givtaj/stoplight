Stoplight alpha.6 changes how an edited request is sent: **Continue Edited** now replaces only what you changed. The Chrome Web Store still serves alpha.5 until this version passes Store review. [Add Stoplight to Chrome](https://chromewebstore.google.com/detail/stoplight/hmiegichaapkmpplleopipdbpdfafhpk)

### Changes since alpha.5

- **Continue Edited** replaces only what you changed. Headers and body bytes you left alone go out exactly as Chrome holds them, so a header edit no longer rewrites a CRLF, binary or multipart body, and no longer adds `Content-Length: 0` to a `GET`.
- Requests without a body are editable. Headers stay editable when the body is inspect-only. A body that is not valid UTF-8 is labelled binary and continues unchanged.
- A request the page cancels, for example by reloading, leaves the queue. **Play All Originals** carries on past one and reports it in plain words.
- A double click on a Continue button no longer sends the next request. An error stays on screen until your next action. An idle panel reconnects quietly after Chrome stops the background worker and keeps a click made in the meantime.
- The allowlist is saved for the site the panel names, including after the armed tab moves to another site and after **Detach**. Lines that are not valid origins are named, and nothing is saved until they are corrected.
- GraphQL, NDJSON, YAML and AWS JSON bodies are editable text.
- Stoplight now requests three permissions: `debugger`, `sidePanel` and `storage`. Pages opened from a text-fragment link, or with a user name and password in the address, can be armed, and Stoplight no longer runs a script in the page to check its address.
- If a preview fails while Chrome holds a request, Stoplight keeps the request in the queue. Editing stays disabled, and **Continue Unchanged** sends the original.

Two limits are documented and not fixed: requests on pages controlled by a service worker or inside cross-site iframes are not intercepted, and header edits do not survive a 307 or 308 redirect. [Request support](https://github.com/givtaj/stoplight/blob/95c90b5875f1cf39fac01cf2b083910c3235180e/docs/request-support.md)

### Verification

The package was built twice on macOS, from two separate clean clones, and both builds produced the same files byte for byte. From the release commit, 27 Rust tests and 106 unit tests passed. The extracted ZIP passed all 73 browser cases on Chrome for Testing 145 on macOS and 72 of 73 on Chrome for Testing 158 on Linux. The one failure on Chrome 158 is the extension-reload case in `alpha-lifecycle.spec.ts`. Chrome 158 does not load an unpacked extension again after a reload unless Developer mode is on, and the test profile leaves it off. With Developer mode on, the same ZIP reloaded, armed again and released a held request on Chrome 158. This was not checked on a Store installation, which is not unpacked. The docked side panel was not automated. [Release notes](https://github.com/givtaj/stoplight/blob/95c90b5875f1cf39fac01cf2b083910c3235180e/docs/release/release-status.md#v010-alpha6)

### Developer download

The attached `stoplight-v0.1.0-alpha.6.zip` is the package prepared for the Chrome Web Store. For an unpacked installation, download the ZIP and `SHA256SUMS` into the same directory. On macOS run `shasum -a 256 -c SHA256SUMS`, extract the verified ZIP, and select the extracted folder using **Load unpacked** in Chrome’s Extensions page with **Developer mode** enabled.

- Source commit `95c90b5875f1cf39fac01cf2b083910c3235180e`
- Chrome manifest version `0.1.0.6` (displayed as `0.1.0-alpha.6`)
- ZIP SHA-256 `f39d3e89f00dc0cb7a1799861ff1290e45b7346ffc3091c20f6ff069fdaf6c6c`
