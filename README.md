# taxes

Personal software written with AI, free to use.

Self-hosted personal federal tax and quarterly estimated payment tracker. All money is stored as integer cents. The math engine uses integer / BigInt arithmetic only.

## Quick start

Requires Node 22+ and, for pay-stub PDF parsing, `poppler-utils` (`pdftotext`).

```bash
# Debian 12/13
sudo apt-get install -y poppler-utils

npm test
node server.js
```

Runtime configuration:

- `HOST` defaults to `::` (dual-stack IPv6/IPv4, suitable behind a Caddy reverse proxy)
- `PORT` defaults to `3000`
- `DATA_DIR` defaults to `./data` and stores `taxes.sqlite`
- `GET /health` returns `{ "status": "ok", "version": "<version>" }`

The process entry point is `node server.js` at the repository root, matching a systemd `ExecStart=/usr/bin/node /opt/taxes/server.js`.

Open `http://127.0.0.1:3000`. Drop one pay stub PDF or a batch of PDFs, or enter Fed Taxable / Fed Withheld, then save the recommended savings amount. A multi-PDF drop is previewed in Advice Date (or Check Date) order and is saved only after confirmation. Batch review rows show the uploaded filename, including files that failed to parse.

## Adding a tax-year JSON config

Create `config/tax-years/YYYY.json` using the same shape as `2026.json` and `2027.json`:

- Dollar thresholds are integer cents (`1610000` = `$16,100.00`)
- Rates are scaled integers where `100000` = `100%` (`10000` = `10%`, `807` = `0.807%`)
- Restart the server after adding the file, then use **Add year** in the UI

If a year is added before its JSON file exists, the app clones the latest available config so the year can still be opened. Add the official JSON as soon as the numbers are published.

## systemd notes

Set `HOST`, `PORT`, and `DATA_DIR` in the unit file. Schema migrations are additive and run on startup; they never wipe the SQLite database.

Pay-stub parsing writes the uploaded PDF to a temporary file under `DATA_DIR/tmp`, runs `pdftotext -layout`, and removes the temp directory in `finally`. Stdin extraction (`pdftotext -layout - -`) is the fallback if the temp file cannot be used. Temporary files stay under `DATA_DIR` so the app can run with systemd `ProtectSystem=strict` when only `DATA_DIR` is writable (`ReadWritePaths=/var/lib/taxes`). `POST /api/paystubs/parse` accepts multipart form uploads and raw `application/pdf` bodies up to 10 MB. `POST /api/paystubs/batch-preview` sorts parsed stubs by Advice Date (or Check Date) and Advice # (or Check #), flags duplicate Advice # / Check # values, and runs the YTD cross-check in chronological order.

There are no native npm build dependencies. SQLite comes from Node 22's built-in `node:sqlite`.
