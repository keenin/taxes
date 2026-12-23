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
    assert.deepEqual(body, { status: 'ok', version: '0.2.1' });
  });

  it('serves the main page', async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Drop Pay Stub PDF/);
    assert.match(html, /Version 0.2.1/);
    assert.match(html, /<th>File<\/th>/);
    assert.match(html, /accept="\.pdf,application\/pdf"/);
    assert.match(html, /multiple/);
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

  it('parses a side-by-side Boeing PDF from multipart and raw uploads', async () => {
    const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic-boeing-peoplesoft.txt'), 'utf8');
    const pdf = buildSimplePdf(`${fixture}\fADDENDUM\nAdvice Date: 11/26/2026\nAdvice #: 123456789\n`);

    const form = new FormData();
    form.append('file', new Blob([pdf], { type: 'application/pdf' }), 'stub.pdf');
    form.append('year', '2026');
    const multipart = await fetch(`${base}/api/paystubs/parse?year=2026`, { method: 'POST', body: form });
    assert.equal(multipart.status, 200);
    const multipartBody = await multipart.json();
    assert.equal(multipartBody.parsed.header.adviceNumber, '123456789');
    assert.equal(multipartBody.paycheck.fedTaxableCents, 551800);
    assert.equal(multipartBody.paycheck.fedWithheldCents, 0);
    assert.equal(multipartBody.paycheck.grossCents, 603800);
    assert.equal(multipartBody.paycheck.overtimeCents, 45000);
    assert.equal(multipartBody.paycheck.doubleTimeCents, 40000);
    assert.equal(multipartBody.year, 2026);

    const raw = await fetch(`${base}/api/paystubs/parse?year=2026`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/pdf' },
      body: pdf,
    });
    assert.equal(raw.status, 200);
    const rawBody = await raw.json();
    assert.equal(rawBody.paycheck.fedTaxableCents, 551800);
    assert.equal(rawBody.paycheck.netPayCents, 487815);

    const year = await fetch(`${base}/api/years/2026?mode=ytd`);
    const bundle = await year.json();
    assert.equal(bundle.paychecks.length, 1);
  });

  it('returns a visible JSON error when the upload is not a PDF', async () => {
    const res = await fetch(`${base}/api/paystubs/parse?year=2026`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/pdf' },
      body: Buffer.from('this is not a pdf'),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error, /not a PDF/i);
  });

  it('warns when the stub advice year differs from the selected year', async () => {
    const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic-boeing-peoplesoft.txt'), 'utf8');
    const pdf = buildSimplePdf(fixture);
    const form = new FormData();
    form.append('file', new Blob([pdf], { type: 'application/pdf' }), 'stub.pdf');
    form.append('year', '2027');
    const res = await fetch(`${base}/api/paystubs/parse?year=2027`, { method: 'POST', body: form });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.year, 2026);
    assert.equal(body.paycheck.year, 2026);
    assert.ok(body.warnings.some((warning) => /tax year 2026/.test(warning.message)));
  });

  it('sorts a multi-stub batch and flags Advice # duplicates without saving', async () => {
    const firstText = fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic-paystub.txt'), 'utf8');
    const laterText = fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic-paystub-later.txt'), 'utf8');
    const parsePdf = async (text, filename) => {
      const form = new FormData();
      form.append('file', new Blob([buildSimplePdf(text)], { type: 'application/pdf' }), filename);
      form.append('year', '2026');
      const res = await fetch(`${base}/api/paystubs/parse?year=2026`, { method: 'POST', body: form });
      assert.equal(res.status, 200);
      return res.json();
    };
    const later = await parsePdf(laterText, 'later.pdf');
    const first = await parsePdf(firstText, 'first.pdf');
    const duplicate = await parsePdf(firstText, 'duplicate.pdf');

    const preview = await fetch(`${base}/api/paystubs/batch-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        year: 2026,
        items: [
          { filename: 'later.pdf', parsed: later.parsed, paycheck: later.paycheck, year: later.year },
          { filename: 'duplicate.pdf', parsed: duplicate.parsed, paycheck: duplicate.paycheck, year: duplicate.year },
          { filename: 'first.pdf', parsed: first.parsed, paycheck: first.paycheck, year: first.year },
        ],
      }),
    });
    assert.equal(preview.status, 200);
    const body = await preview.json();
    assert.deepEqual(
      body.items.map((item) => item.paycheck.adviceNumber),
      ['100001', '100001', '100002']
    );
    assert.equal(body.items[0].include, true);
    assert.equal(body.items[1].duplicateBatch, true);
    assert.equal(body.items[1].include, false);
    assert.equal(body.items[2].include, true);
    assert.equal(body.saveCount, 2);
    assert.deepEqual(
      body.items.map((item) => item.filename).sort(),
      ['duplicate.pdf', 'first.pdf', 'later.pdf']
    );
    assert.equal(body.items[2].filename, 'later.pdf');
    const included = body.items.find((item) => item.include);
    assert.ok(included.preview.recommendedSetAsideCents >= 0);
    assert.ok(body.items[2].paycheck.displayOtPremiumCents > 0);

    const year = await fetch(`${base}/api/years/2026?mode=ytd`);
    const bundle = await year.json();
    assert.equal(bundle.paychecks.length, 1);
  });

  it('parses a Check Date off-cycle PDF and keeps filenames on batch preview rows', async () => {
    const offcycleText = fs.readFileSync(
      path.join(__dirname, 'fixtures', 'synthetic-boeing-offcycle.txt'),
      'utf8'
    );
    const form = new FormData();
    form.append('file', new Blob([buildSimplePdf(offcycleText)], { type: 'application/pdf' }), 'award-gross-up.pdf');
    form.append('year', '2026');
    const parsedRes = await fetch(`${base}/api/paystubs/parse?year=2026`, { method: 'POST', body: form });
    assert.equal(parsedRes.status, 200);
    const parsedBody = await parsedRes.json();
    assert.equal(parsedBody.parsed.header.adviceDate, '2026-10-09');
    assert.equal(parsedBody.parsed.header.adviceNumber, '098765432');
    assert.equal(parsedBody.paycheck.fedTaxableCents, 1850);
    assert.equal(parsedBody.paycheck.fedWithheldCents, 420);
    assert.equal(parsedBody.paycheck.netPayCents, 0);

    const preview = await fetch(`${base}/api/paystubs/batch-preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        year: 2026,
        items: [
          {
            filename: 'award-gross-up.pdf',
            parsed: parsedBody.parsed,
            paycheck: parsedBody.paycheck,
            year: parsedBody.year,
          },
          {
            filename: 'unknown-format.pdf',
            error: 'Could not read Advice Date or Check Date from this pay stub.',
            include: false,
          },
        ],
      }),
    });
    assert.equal(preview.status, 200);
    const body = await preview.json();
    const parsedRow = body.items.find((item) => item.filename === 'award-gross-up.pdf');
    const errorRow = body.items.find((item) => item.filename === 'unknown-format.pdf');
    assert.ok(parsedRow);
    assert.ok(errorRow);
    assert.equal(parsedRow.include, true);
    assert.equal(errorRow.status, 'Error');
    assert.equal(errorRow.include, false);
    assert.equal(errorRow.filename, 'unknown-format.pdf');
  });
});
