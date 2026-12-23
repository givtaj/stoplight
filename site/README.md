# Stoplight website

`public/` is the complete static document root for the [Stoplight website](https://stoplight.givtaj.workers.dev/). It contains the HTML, CSS, the browser-local demo, a small script that offers phone visitors a copy-link button, images, the social preview image (`assets/og.png`, 1200 × 630), fonts and font licenses. Serve the directory as-is.

From the repository root, preview it on your machine with Python 3.

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory site/public
```

Open [the local preview](http://127.0.0.1:8000/). The held note starts with “Red light” and an editable “Green light” draft. Try **Continue Edited** and check the title at the destination. Choose **Try again**, type a custom title, then choose **Continue Unchanged**. The simulated app should receive “Red light”. **Restore original** lets you start editing from the original title. **Reset** starts over, including during delivery.

The demo never intercepts or sends a real request. Titles stay in page memory. The Content Security Policy blocks network connections, form submissions, inline scripts and inline styles. The phone copy action copies the canonical public homepage address even during local review.

## Website checks

With the server running, use the Playwright dependency from the extension’s existing development environment and its Chromium browser.

```sh
node site/check.cjs http://127.0.0.1:8000/
```

These local checks exercise the two choices, custom and escaped titles, focus, touch, reduced motion, clipboard success and fallback, narrow layouts, link targets, and rendering with WebGL or canvas unavailable. The checks reject off-origin requests and report console and CSP errors. They do not install the extension or submit anything to the [practice page](../practice/README.md).

## Assets and rendering

The gate has two local WebP renders of the same original 3D model. `signal.js` projects the light paths and animates the selected request with Canvas 2D. With reduced motion the scene goes directly to the result. Without canvas the static connection and HTML controls still work. No rendering tools or build step are needed to serve the site.

To regenerate only the gate images from the repository root with Blender 5 and Cycles, run the following command. The script writes `gate-held.webp` and `gate-open.webp` to the current directory.

```sh
(cd site/public/assets && blender -b -P ../../art/signal.py -- 760 28 held open)
```

The walkthrough images are WebP copies of the project's [alpha.4 screenshots](../docs/screenshots/alpha.4/). Instrument Sans and Instrument Serif are distributed with their [Sans](public/assets/instrument-sans-OFL.txt) and [Serif](public/assets/instrument-serif-OFL.txt) licenses.

## Deploy

[`wrangler.jsonc`](wrangler.jsonc) deploys `public/` to the existing `stoplight` Worker that serves the website. It uploads only the static files and adds no Worker code. You need [Wrangler](https://developers.cloudflare.com/workers/wrangler/) signed in to the Cloudflare account that owns the Worker (`npx wrangler whoami`).

```sh
cd site
npx wrangler deploy --message "Stoplight site $(git rev-parse --short HEAD)"
```

Deploy from a clean checkout of `master` so the live site matches the reviewed source. To put the previous version back, run `npx wrangler deployments list` and then `npx wrangler rollback <version-id>`.
