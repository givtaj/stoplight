# Which requests can I edit?

Stoplight holds outgoing Fetch and XMLHttpRequest (XHR) calls from one armed Chrome tab when the destination matches an origin in its allowlist. It shows the request’s method and URL and lets you edit headers and body text when Chrome supplies a complete, supported body. To see the receiving side, try the [local order demo](../demo/README.md).

| What the page sends | What you can do in Stoplight | Example |
| --- | --- | --- |
| JSON, plain text, XML or a URL-encoded form | Edit **Body payload** or **Raw headers**, then **Continue Edited**. | In the local demo, change an order’s JSON status or a Unicode text value. |
| A bodyless request | Inspect the headers and choose **Continue Unchanged** to send it with an empty body. | **Send bodyless GET** in the local demo. |
| A multipart upload or a payload declared as binary | Inspect the available details and continue unchanged. Chrome can omit the file preview. | **Send multipart form** or **Send binary payload** in the local demo. |
| A truncated or unavailable body | Inspect the available preview. Both editors are disabled. **Continue Unchanged** forwards the original. | A text upload over the 1 MiB preview limit. [Capture tests](../extension/tests/e2e/alpha-capture.spec.ts) |
| A CORS preflight labeled in the queue | Choose **Continue Unchanged** for the browser’s permission check. If the server allows the indicated method, look for the actual request next. | The browser can send `OPTIONS` before a cross-origin JSON `POST`. [Verified example](release/alpha.2-verification.md#public-download-and-installation) |
| Images, scripts or stylesheets loaded as page resources | Chrome loads them outside the queue. | **Load image, script and stylesheet** in the local demo. |

Stoplight uses the declared content type to classify a payload. If the content type is missing, it uses the captured text to recognize JSON, XML and form data.

## Why is my request missing?

Check **Arm target** and confirm the intended tab is armed. Trigger a fresh action on the page. Stoplight intercepts requests at send time, so earlier traffic and server responses are outside its scope.

On first use the allowlist starts with the page origin. Later sessions restore the origins saved for that site. If your page at `https://app.example.com` sends its API call to `https://api.example.com/orders`, add `https://api.example.com` on its own line under **Origin allowlist**. Choose **Save Allowlist**, then repeat the action. Matching uses the exact scheme, hostname and port. Each subdomain needs its own entry, and `localhost` and `127.0.0.1` count as different hosts.

## What happens to held requests?

**Continue Edited** sends the selected draft to the request’s original URL. **Continue Unchanged** sends the selected original. **Play All Originals** sends every queued original in order and discards their drafts.

Closing the panel clears its drafts and leaves interception active. Reopen it to handle the queue. **Detach** ends the session and can release held originals. To check a delivery, look for the result on the page or a receipt at the server. **Forwarded** in Stoplight means Chrome accepted the continue command. [How Stoplight handles request data](privacy/data-handling.md)

In the development build’s TestYard Notes walkthrough, select **Show the saved title from TestYard’s POST reply** before **Continue Edited**. The queue displays the title returned by the notes API, even while the list refresh is held. Choose **Continue Unchanged** for that GET to let the page update.
