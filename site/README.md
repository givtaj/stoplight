# Stoplight website

`public/` is the complete static document root for the [Stoplight website](https://stoplight.givtaj.workers.dev/). It contains the HTML, CSS, browser-local demo, images, fonts and font licenses. Serve the directory as-is.

From the repository root, preview it on your machine with Python 3.

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory site/public
```

Open [the local preview](http://127.0.0.1:8000/). Choose **Continue unchanged** to see a simulated receipt for “Red light”. Choose **Reset demo**, **Use green title**, then **Continue edited** to see “Green light”. The sample runs entirely in the page. Press Ctrl-C in the terminal to stop the server.

The field-test images come from the project's [alpha.4 screenshots](../docs/screenshots/alpha.4/). Instrument Sans and Instrument Serif are distributed with their [Sans](public/assets/instrument-sans-OFL.txt) and [Serif](public/assets/instrument-serif-OFL.txt) licenses.
