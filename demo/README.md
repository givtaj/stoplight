# Make your first edit on localhost

Send a draft order from a demo page, change its status while Chrome holds the request, and read back the value your local server received.

<a id="run"></a>

## Start the demo

You need Node.js, a checkout of this repository, and Chrome with Stoplight installed. The demo server uses Node’s standard library. [Install Stoplight from the Chrome Web Store](https://chromewebstore.google.com/detail/stoplight/hmiegichaapkmpplleopipdbpdfafhpk) · [Build and install from source](../README.md#build)

From the repository root, run

```sh
node demo/server.mjs
```

Open the loopback URL printed in your terminal, usually `http://127.0.0.1:43118`. Keep the terminal running.

<a id="demo-flow"></a>

## Change the order status

1. On the demo tab, open Stoplight from Chrome’s Extensions menu. Check the URL under **Arm target**, then choose **Arm Current Tab**. Chrome displays its debugger notice.
2. On the demo page, choose **Send editable JSON**. The **Event log** shows a pending request and Stoplight holds `POST /api/orders/draft`. The **Server receipts** count stays where it was.
3. In Stoplight, select the held request. In **Body payload**, change `"status":"original"` to `"status":"edited"`, leaving `"amount":42` in place. The panel shows **edited, held** while the draft is still yours to change.
4. Choose **Continue Edited**. On the demo page, compare **Original status** (`original`) with **Received status** (`edited`). The **Server receipts** count increases by one. The **Event log** entry marked **OK** shows the method, path and received body.
5. Choose **Detach** in Stoplight. Press Ctrl+C in the terminal when you finish. The demo server keeps receipts in memory for the life of that process.

If the page receives the original immediately, check the target URL and the panel’s **Origin allowlist**. It must include the demo’s exact scheme, hostname and port. After saving the allowlist, send a fresh request.

## Try another request

| Demo action | What to check |
| --- | --- |
| **Queue three requests** | Make a draft for one, then choose **Play All Originals**. The server receives the three originals in queue order. |
| **Send Unicode text**, **Send URL-encoded form**, **Send XML** | Edit a value and compare the received body and `bodyHex` in the event log. |
| **Send bodyless GET** | From the first release after 0.1.0-alpha.7, turn on **Also hold reads (GET, HEAD)** at the bottom of the side panel first. Choose **Continue Unchanged**. The receipt shows an empty body. |
| **Send multipart form**, **Send binary payload** | The body cannot be edited. Choose **Continue Unchanged** to deliver the original bytes. |
| **Load image, script and stylesheet** | The page logs the asset loads and the Stoplight queue stays clear of them. |

For cross-origin requests, unavailable previews and session behavior, see the [request support guide](../docs/request-support.md).
