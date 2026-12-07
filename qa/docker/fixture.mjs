import { once } from 'node:events';
import { createServer } from 'node:http';

const paths = {
  unchanged: '/qa/unchanged',
  edited: '/qa/edited',
  first: '/qa/queue/first',
  second: '/qa/queue/second',
};
const original = '{"note":"café","delivery":"original"}\n';
const edited = '{"note":"café","delivery":"edited"}\n';

function fixturePage() {
  const actions = {
    unchanged: [paths.unchanged],
    edited: [paths.edited],
    queue: [paths.first, paths.second],
  };
  const controls = Object.keys(actions).map(id =>
    `<p><button id="${id}">${id}</button> <output id="${id}-status"></output></p>`,
  ).join('\n');
  return `<!doctype html><meta charset="utf-8"><title>Stoplight local QA</title>
    <link rel="icon" href="data:,">
    ${controls}
    <script>
      const actions = ${JSON.stringify(actions)};
      const original = ${JSON.stringify(original)};
      for (const [id, urls] of Object.entries(actions)) {
        const button = document.getElementById(id);
        const status = document.getElementById(id + '-status');
        button.onclick = async () => {
          button.disabled = true;
          status.textContent = 'pending';
          try {
            const responses = await Promise.all(urls.map(url => fetch(url, {
              method: 'POST', headers: { 'content-type': 'application/json' }, body: original,
            })));
            status.textContent = responses.map(response => response.status).join(',');
          } catch {
            status.textContent = 'failed';
          }
        };
      }
    </script>`;
}

export async function startFixture() {
  const receipts = [];
  const acceptedPaths = new Set(Object.values(paths));
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(fixturePage());
      return;
    }
    if (req.method !== 'POST' || !acceptedPaths.has(req.url)) {
      res.writeHead(404).end();
      return;
    }
    // Reserve the receipt on arrival so a duplicate or reordered POST is observable immediately.
    const receipt = { path: req.url, body: null };
    receipts.push(receipt);
    const chunks = [];
    try {
      for await (const chunk of req) chunks.push(chunk);
      receipt.body = Buffer.concat(chunks);
      res.writeHead(201, { 'content-type': 'text/plain' }).end('received');
    } catch {
      res.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${server.address().port}/`, paths, original, edited, receipts,
    close() {
      const done = once(server, 'close');
      server.close();
      server.closeAllConnections();
      return done;
    },
  };
}
