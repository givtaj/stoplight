# D4 · Stoplight browser QA

Run the M2 recovery build against a disposable loopback receiver in headless Linux Chromium. The driver arms a fixture tab through Stoplight’s packaged panel page and uses its **Continue Unchanged**, **Continue Edited** and **Play All Originals** controls. The receiver checks the original and edited payloads, counts deliveries, and records the order of the two queued originals.

## Run from the repository root

Use a full clone of the public repository, the verified alpha.5 upload ZIP, Node 22.12 or newer in the 22.x series, Python 3, the extension’s npm dependencies from commit `aa34151` in the local npm cache, and a local Linux ARM64 Docker engine. The QA runner reuses the cached D1 Daedlo image `daedlo-universal:d1-alpha7-arm64-7f8d44008fbc`. The runner checks its image ID and architecture before building. It uses Docker's local legacy builder, available in the tested Docker Engine 29.9.3.

```bash
set -e
d4_work=$(mktemp -d)
qa/docker/prepare-m2.sh \
  outputs/chrome-web-store-alpha.5/stoplight-v0.1.0-alpha.5.zip \
  "$d4_work/extension"
qa/docker/run.sh "$d4_work/extension" "$d4_work/evidence"
cat "$d4_work/evidence/stoplight-browser.json"
cat "$d4_work/evidence/stoplight-run.json"
```

Supply the path to your copy of the original upload ZIP (SHA-256 `860b6b2187f8f10ee1880500997d7f9b64379f34a2943b17c64048bc090bf821`). The ZIP is a maintainer input. Preparation takes recovery source [aa34151](https://github.com/givtaj/stoplight/commit/aa34151e3190a056d51d3d759fadc5524766fa59) and uses the alpha.5 manifest from [d3bea24](https://github.com/givtaj/stoplight/commit/d3bea2469705e2643cf39097bcb3130841ebadd0). These reproduce M2’s extension source tree `95e2806c40f873a9fb2fe5763a8f00361339145c` before the alpha.6 version bump. Both commands require fresh output directories. If you already have the built M2 extension, pass that directory directly to `run.sh`. The runner verifies the manifest, panel HTML and runtime assets against the M2 fingerprint before and after the run. Missing cached inputs stop the run before a pull. The unpacked extension is mounted read-only and stays on the host. The QA image contains the fixture and driver on top of the cached browser runtime.

The container uses `--network none`, a private browser profile in tmpfs and a loopback-only HTTP listener. The host receives case counts, synthetic endpoint paths, payload lengths, SHA-256 digests, browser identity and cleanup results. A unique run label scopes cleanup to that run's container and QA image.

**Coverage.** A passing run records three cases and four HTTP 201 deliveries. Each hold and each post-action duplicate check lasts at least 750 ms. Queued release must preserve arrival order. Docker exercises the extension page in headless Chromium. The native toolbar dock and an actual Chrome Web Store installation each require separate browser evidence.
