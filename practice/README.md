# Stoplight practice page

This is the page for the first walkthrough, [Try it with a note](../README.md#try-it-with-a-note). It sends one note and shows the title it sent beside the title the server received.

- `public/` is the page. Cloudflare serves its files as they are, with the headers from `_headers`.
- `worker.mjs` is the server. It answers `POST /api/notes` with the note's title and stores nothing.
- `wrangler.jsonc` sets up a Cloudflare Worker of its own, `stoplight-practice`, apart from the [website](../site/README.md).

The extension's unit and browser tests use these files. Run them from `extension/`, as [AGENTS.md](../AGENTS.md) describes.

## Preview

```sh
cd practice
npx wrangler dev
```

[Wrangler](https://developers.cloudflare.com/workers/wrangler/) prints the local address. The side panel's example hints appear only at the public address.

## Deploy

You need Wrangler signed in to the Cloudflare account that has the `stoplight` Worker (`npx wrangler whoami`). Deploy from a clean checkout of the reviewed commit.

```sh
cd practice
npx wrangler deploy --message "Stoplight practice page $(git rev-parse --short HEAD)"
```

The first deploy creates the Worker at <https://stoplight-practice.givtaj.workers.dev/>. To put an earlier version back, run `npx wrangler deployments list` and then `npx wrangler rollback <version-id>`.
