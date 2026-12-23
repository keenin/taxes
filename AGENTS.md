# Agent rules for this repository

- Bump the visible `MAJOR.MINOR.PATCH` version in `package.json` on every change. The UI reads that version.
- Never wipe user data. Schema migrations must be additive and safe across restarts.
- Zero floating-point math in the math engine. Store money as integer cents. Parse decimal strings directly to cents. Use `roundHalfUpDiv` with `BigInt`.
- Zero personal data in the repo: no real names, addresses, employee IDs, account numbers, or real pay figures. Tests use synthetic data only.
- Keep diffs readable.
- Run `npm test` before considering a change complete.
- Public repo. Do not commit `data/`, SQLite files, or uploaded PDFs.
- Entry point is `node server.js`. Honor `HOST` (default `::`), `PORT` (default `3000`), and `DATA_DIR` (default `./data`). PDF temp files belong under `DATA_DIR`, never only `/tmp`.
