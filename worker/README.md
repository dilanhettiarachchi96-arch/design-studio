# Share-image worker

Renders a branded share card trio (`og.jpg` 1200×630, `square.jpg` 1080×1080,
`story.jpg` 1080×1920 — each at 2× device pixels) for news articles and publishes
them, then records the URLs back on the article row.

It exists because **Vercel cannot run the studio**: rendering needs Chrome and the
studio's Python helpers. So the website stays serverless and this worker runs on
the Mac (or any machine you control).

```
articles with share_image_status = 'pending'
        │
        ├─ worker --once / --watch ──► ./bin/studio news --brand <brand> --data <job.json>
        │                                         │
        │                                         └─► og.jpg · square.jpg · story.jpg
        └─ storage.put()  ──►  share/<brand>/<id>/{og,square,story}.jpg
                                    │
                                    └─► row: urls + hash + status = 'ready'
```

## Run it

```bash
cd design-studio

node worker/src/index.ts --status                 # how many rows need work, and free disk
node worker/src/index.ts --once                   # one pass, then exit (cron / launchd)
node worker/src/index.ts --watch                  # poll every pollSeconds until Ctrl-C
node worker/src/index.ts --once --dry-run         # say what would happen, change nothing
node worker/src/index.ts --once --limit 5         # backfill the five oldest
node worker/src/index.ts --once --since 2026-01-01
node worker/src/index.ts --once --lang ta         # only Tamil articles
node worker/src/index.ts --once --id <article-id> # retry one article
node worker/src/index.ts --once --force           # re-render everything pending
```

Adapters and behaviour live in `worker.config.json`:

| Setting | Default | Notes |
| --- | --- | --- |
| `store.kind` | `json` | `json` = fixture file (rehearsals/tests) · `postgres` = the articles table via `DATABASE_URL` |
| `storage.kind` | `local` | `local` = copy into `publish/` · `supabase` = Storage REST API |
| `concurrency` | `1` | hard-capped at 2 (8 GB machine) |
| `retries` / `backoffMs` | `3` / `[2s, 8s, 20s]` | bounded — never loops for ever |
| `pollSeconds` | `30` | `--watch` interval |
| disk floor | from `design/config.json` (`disk.hardFloorGB`, 2.5 GB) | one number to change, shared with the studio |

Environment (names only — never commit values):

```
DATABASE_URL                      # store=postgres
SUPABASE_URL
SUPABASE_SERVICE_ROLE_KEY         # storage=supabase (server-side only)
SUPABASE_BUCKET                   # default: media
STUDIO_BRAND                      # default: serendib-journal
STUDIO_PUBLIC_BASE_URL            # store=local only, for rehearsals
```

## What it guarantees

* **Disk floor first.** Below 2.5 GB free the pass *pauses*: no renders, no status
  changes, no article marked failed. A full disk is transient; an article is not
  at fault. Dry runs still work while paused.
* **A failure never stops the batch.** Three attempts with backoff, then the row is
  `failed` with a short reason and the pass moves on.
* **Idempotent.** Re-running renders nothing and uploads nothing: a ready row with
  an unchanged content hash is reused. The hash covers title (including localised
  objects), language, image and brand, so re-rendering happens exactly when the
  card would look different.
* **Self-healing status.** A row that is `pending` but whose files and hash are
  intact is repaired to `ready` instead of being re-rendered — otherwise the site
  would keep using its fallback image even though the cards exist.
* **No secrets in logs.** `worker/logs/worker.log` (JSONL, rotated at 5 MB) passes
  every value through a redactor that masks known env secret values, JWTs,
  connection strings and long opaque tokens.
* **Paths cannot escape.** Article ids and storage paths are validated; the local
  storage refuses to write outside its publish root.

## Tests

```bash
node --test design/worker/tests/worker.test.mjs
```

Twelve tests cover the queue, retries, failure isolation, idempotency, the hash
rules, the disk pause, dry runs, filters, log redaction and path escapes — all
against the JSON adapter, with no Chrome and no real cards.

## Reuse for another site

1. Copy `brands/<existing>/` to `brands/<new-site>/`, edit colours and logo
   (`studio doctor` validates it).
2. Point the worker at it: `STUDIO_BRAND=<new-site>` or `--brand`.
3. Keep the same storage bucket; paths become `share/<new-site>/<id>/…`.
4. Nothing else changes — the studio picks up the kit, the worker is site-agnostic.
