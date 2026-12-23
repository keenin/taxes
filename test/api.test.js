'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../server');
const { buildSimplePdf } = require('./helpers');

describe('HTTP API', () => {
  let dir;
  let server;
  let base;

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taxes-api-'));
    server = createServer({ dataDir: dir });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns health JSON', async () => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body, { status: 'ok', version: '0.1.0' });
  });

  it('serves the main page', async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Drop Pay Stub PDF/);
    assert.match(html, /Version 0.1.0/);
  });

  it('saves a manual paycheck and returns a year picture', async () => {
    const preview = await fetch(`${base}/api/years/2026/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adviceDate: '2026-01-16',
        fedTaxableCents: 440000,
        fedWithheldCents: 62000,
        grossCents: 450000,
      }),
    });
    assert.equal(preview.status, 200);
    const previewBody = await preview.json();
    assert.ok(previewBody.recommendedSetAsideCents >= 0);

    const saved = await fetch(`${base}/api/years/2026/paychecks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adviceDate: '2026-01-16',
        fedTaxableCents: 440000,
        fedWithheldCents: 62000,
        grossCents: 450000,
        savedCents: previewBody.recommendedSetAsideCents,
      }),
    });
    assert.equal(saved.status, 201);

    const year = await fetch(`${base}/api/years/2026?mode=ytd`);
    const bundle = await year.json();
    assert.equal(bundle.paychecks.length, 1);
    assert.equal(bundle.picture.paycheckCount, 1);
  });

  it('parses an uploaded synthetic PDF without auto-saving', async () => {
    const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic-paystub.txt'), 'utf8');
    const pdf = buildSimplePdf(fixture);
    const form = new FormData();
    form.append('file', new Blob([pdf], { type: 'application/pdf' }), 'stub.pdf');
    form.append('year', '2026');
    const res = await fetch(`${base}/api/paystubs/parse?year=2026`, { method: 'POST', body: form });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.parsed.header.adviceNumber, '100001');
    assert.equal(body.paycheck.fedTaxableCents, 440000);
    const year = await fetch(`${base}/api/years/2026?mode=ytd`);
    const bundle = await year.json();
    assert.equal(bundle.paychecks.length, 1);
  });
});
