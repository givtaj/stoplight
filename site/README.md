# Stoplight website

`public/` is the complete static document root for the [Stoplight website](https://stoplight.givtaj.workers.dev/). It contains the HTML, CSS, the browser-local demo, a small script that offers phone visitors a copy-link button, images, the social preview image (`assets/og.png`, 1200 × 630), fonts and font licenses. Serve the directory as-is.

From the repository root, preview it on your machine with Python 3.

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory site/public
```

Open [the local preview](http://127.0.0.1:8000/). Choose **Continue unchanged** to see a simulated receipt for “Red light”. Choose **Reset demo**, **Use green title**, then **Continue edited** to see “Green light”. The sample runs entirely in the page. Press Ctrl-C in the terminal to stop the server.

The walkthrough images are WebP copies of the project's [alpha.4 screenshots](../docs/screenshots/alpha.4/). The page keeps a strict Content Security Policy, so all styles live in `site.css` and `demo.css` and all scripts in `demo.js` and `site.js`; inline `style` attributes and inline scripts are blocked. Instrument Sans and Instrument Serif are distributed with their [Sans](public/assets/instrument-sans-OFL.txt) and [Serif](public/assets/instrument-serif-OFL.txt) licenses.

## Deploy

[`wrangler.jsonc`](wrangler.jsonc) deploys `public/` to the existing `stoplight` Worker that serves the website. It uploads only the static files and adds no Worker code. You need [Wrangler](https://developers.cloudflare.com/workers/wrangler/) signed in to the Cloudflare account that owns the Worker (`npx wrangler whoami`).

```sh
cd site
npx wrangler deploy --message "Stoplight site $(git rev-parse --short HEAD)"
```

Deploy from a clean checkout of `master` so the live site matches the reviewed source. To put the previous version back, run `npx wrangler deployments list` and then `npx wrangler rollback <version-id>`.
