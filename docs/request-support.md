# Which requests can I edit?

Stoplight holds outgoing Fetch and XMLHttpRequest (XHR) writes, such as `POST`, `PUT`, `PATCH` and `DELETE`, from one armed Chrome tab when the destination matches an origin in its allowlist. Reads (`GET` and `HEAD`) go out at once unless you turn on **Also hold reads (GET, HEAD)** at the bottom of the side panel. A read that needs a CORS preflight is held at its `OPTIONS` request first. Holding only writes is the default from the first release after 0.1.0-alpha.7. Versions up to 0.1.0-alpha.7 hold reads too. Stoplight shows a held request’s method and URL and lets you edit its headers. You can also edit the body when it is text that Chrome supplies in full. To see the receiving side, try the [local order demo](../demo/README.md).

| What the page sends | What you can do in Stoplight | Example |
| --- | --- | --- |
| JSON, plain text, XML, GraphQL, NDJSON, YAML or a URL-encoded form | Edit **Body payload** or **Raw headers**, then **Continue Edited**. | In the local demo, change an order’s JSON status or a Unicode text value. |
| A read: a `GET` or `HEAD` | It goes out at once, unchanged. If it needs a CORS preflight, Stoplight holds the `OPTIONS` request first. To hold reads too, turn on **Also hold reads (GET, HEAD)**. | The list a page loads after a save. |
| A bodyless request, such as a `DELETE`, or a `GET` while reads are held | Edit **Raw headers**, then **Continue Edited**. A header edit adds no body. | **Send bodyless GET** in the local demo. |
| A multipart upload or a payload declared as binary | Inspect the available details. The body continues unchanged, and you can edit **Raw headers**. Chrome can omit the file preview. | **Send multipart form** or **Send binary payload** in the local demo. |
| Text that is not valid UTF-8, such as a Latin-1 form | Stoplight labels it binary. The body continues unchanged, and you can edit **Raw headers**. | A form posted from a page that uses a legacy character set. [Byte-level tests](../extension/tests/e2e/request-fidelity.spec.ts) |
| A truncated or unavailable body | Inspect the available preview. The body continues unchanged, and you can edit **Raw headers**. | A text upload over the 1 MiB preview limit. [Capture tests](../extension/tests/e2e/alpha-capture.spec.ts) |
| A header value that is not valid UTF-8, such as a name with accents in the headers of a plain `fetch()` | From the first release after 0.1.0-alpha.7, Stoplight shows the value as the page sent it, and all headers of that request continue unchanged, because Chrome would change the value with any header edit. You can still edit a text body. There are [a few exceptions](#what-happens-to-held-requests). | `x-name: José Müller`. [Byte-level tests](../extension/tests/e2e/request-fidelity.spec.ts) |
| A CORS preflight labeled in the queue | Choose **Continue Unchanged** for the browser’s permission check. If the server allows the indicated method, look for the actual request next. A `GET` or `HEAD` then goes out at once unless **Also hold reads (GET, HEAD)** is on. | The browser can send `OPTIONS` before a cross-origin JSON `POST`. [Verified example](release/alpha.2-verification.md#public-download-and-installation) |
| Images, scripts or stylesheets loaded as page resources | Chrome loads them outside the queue. | **Load image, script and stylesheet** in the local demo. |

Stoplight uses the declared content type to classify a payload. If the content type is missing, it uses the captured text to recognize JSON, XML and form data.

## Why is my request missing?

Check **Arm target** and confirm the intended tab is armed. Trigger a fresh action on the page. Stoplight intercepts requests at send time, so earlier traffic and server responses are outside its scope.

From the first release after 0.1.0-alpha.7, reads (`GET` and `HEAD`) are not held unless **Also hold reads (GET, HEAD)** is on at the bottom of the side panel.

Stoplight can hold requests from same-site frames and dedicated workers. Cross-site frames require Chrome 125 or newer. On older versions, Stoplight leaves those frames alone and shows a notice. While a tab is armed, its pages bypass their service worker, as DevTools’ **Bypass for network** does, so their requests can be held. A response the worker would have served from its cache comes from the server instead until you choose **Detach**. The same applies to API mocks a service worker provides, such as Mock Service Worker, and headers it adds. The panel says “Service workers are skipped until you detach” while this is in effect.

Some traffic is still sent without appearing in the queue, even when the destination is in the allowlist: requests a service worker or shared worker sends on its own, such as background sync, and `navigator.sendBeacon` pings. When Stoplight sees an allowlisted Fetch or XHR call that it would hold go out without being held, the queue shows a notice with the number of such requests and the last one, except for calls from dedicated workers and some calls that end without a response. Versions up to 0.1.0-alpha.7 also miss calls after some redirects and calls that end without a response. The notice also says when Chrome did not let Stoplight bypass the service worker or hold requests from cross-site frames. If a page has both a service worker and a dedicated worker, reload it after you arm the tab. Until then, the service worker can still answer the dedicated worker’s calls.

On first use the allowlist starts with the page origin. Later sessions restore the origins saved for that site. If your page at `https://app.example.com` sends its API call to `https://api.example.com/orders`, add `https://api.example.com` on its own line under **Origin allowlist**. Choose **Save Allowlist**, then repeat the action. Matching uses the exact scheme, hostname and port. Each subdomain needs its own entry, and `localhost` and `127.0.0.1` count as different hosts. If another extension redirects a call, Stoplight can hold it only at its new address, so that origin has to be in the allowlist. The panel names the site each list is saved for. If a line is not a full origin, Stoplight names it and saves nothing until you correct it.

## What happens to held requests?

**Continue Edited** sends the selected draft to the request’s original URL. Only what you changed is replaced: headers and body bytes you left alone go out exactly as Chrome holds them. Header values that are not valid UTF-8 are an exception in a cookie, in a request from a dedicated worker and in a redirected `keepalive` request: once you edit any header of that request, such a value goes out with letters missing. Versions up to 0.1.0-alpha.7 do this in every request. There, an edit can also change a body’s line breaks and cut a no-break space from the ends of a header value. **Continue Unchanged** sends the selected original. **Play All Originals** sends every queued original in order and discards their drafts.

If the page cancels a held request, for example by reloading or leaving the page, Stoplight removes it from the queue. That request was never sent.

A header edit applies to the request you continue. If the server answers with a 307 or 308 redirect, Chrome sends the redirected request with the page’s original headers and your edited body. When the redirect target is in the allowlist, that request is held again, so you can repeat the header edit there.

Closing the panel clears its drafts and leaves interception active. Reopen it to handle the queue. **Detach** ends the session and can release held originals. To check a delivery, look for the result on the page or a receipt at the server. **Forwarded** in Stoplight means Chrome accepted the continue command. [How Stoplight handles request data](privacy/data-handling.md)

To see a delivery from both sides, [try it with a note](../README.md#try-it-with-a-note) on Stoplight’s practice page. The page shows the title it sent and the title its server received.
