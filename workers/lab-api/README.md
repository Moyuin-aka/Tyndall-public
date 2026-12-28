# Lab API Worker

Optional Cloudflare Worker serving the Calibre `/books` OPDS proxy, Beszel `/servers` metrics endpoints, and Karakeep `GET /bookmarks`.

## Configuration

Set secrets in the Cloudflare Dashboard or with `wrangler secret put`:
- `BESZEL_EMAIL` and `BESZEL_PASSWORD` (for `/servers`)
- `KARAKEEP_API_KEY` (for `/bookmarks`)

Optional plaintext environment variables:
- `ALLOW_ORIGINS`: comma-separated allowed CORS origins (defaults to `https://example.com,https://api.example.com,http://localhost:4321`)
- `BESZEL_URL`: Beszel HTTPS origin (defaults to `https://servers.example.com`)
- `KARAKEEP_URL`: Karakeep HTTPS origin (defaults to `https://marks.example.com`)
- `KARAKEEP_LIST_ID`: optional Karakeep list ID to restrict published bookmarks
- `BOOKS_URL`: Calibre-Web / OPDS HTTPS origin (defaults to `https://books.example.com`)

Then set `PUBLIC_BOOKMARK_API` / `PUBLIC_SERVER_API` / `PUBLIC_OPDS_URL` / `PUBLIC_BOOKS_BASE` in your site `.env` to point at your deployed Worker.

## Tests and deployment

```sh
node --test workers/lab-api/worker.test.mjs workers/lab-api/bookmarks.test.mjs
wrangler deploy --config workers/lab-api/wrangler.toml
```
