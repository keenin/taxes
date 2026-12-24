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
    assert.deepEqual(body, { status: 'ok', version: '0.4.0' });
  });

  it('serves the main page', async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Drop Pay Stub PDF/);
    assert.match(html, /Version 0.4.0/);
    assert.match(html, /Charitable \/ Tithing/);
    assert.match(html, /1040 Breakdown/);
    assert.match(html, /id="form1040-breakdown"/);
    assert.match(html, /Total Taxable Income/);
    assert.match(html, /id="gross-taxable-income"/);
    assert.match(html, /id="taxable-after-deductions"/);
    assert.match(html, /<tfoot>/);
    assert.match(html, /id="paychecks-total-taxable"/);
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

  it('returns zero taxable income and paycheck totals for an empty year', async () => {
    const year = await fetch(`${base}/api/years/2027?mode=ytd`);
    assert.equal(year.status, 200);
    const bundle = await year.json();
    assert.equal(bundle.paychecks.length, 0);
    assert.equal(bundle.picture.grossTaxableIncomeCents, 0);
    assert.equal(bundle.picture.taxableIncomeCents, 0);
    assert.deepEqual(bundle.picture.paycheckTotals, {
      fedTaxableCents: 0,
      fedWithheldCents: 0,
      grossCents: 0,
      savedCents: 0,
    });

    const listed = await fetch(`${base}/api/years/2027/paychecks`);
    assert.equal(listed.status, 200);
    const paychecksBody = await listed.json();
    assert.deepEqual(paychecksBody.paychecks, []);
    assert.deepEqual(paychecksBody.totals, bundle.picture.paycheckTotals);
  });

  it('returns YTD and Projected taxable income plus exact paycheck totals', async () => {
    const first = await fetch(`${base}/api/years/2027/paychecks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adviceDate: '2027-01-15',
        fedTaxableCents: 2000000,
        fedWithheldCents: 280000,
        grossCents: 2100000,
        otPremiumCents: 90000,
        savedCents: 80000,
      }),
    });
    assert.equal(first.status, 201);
    const second = await fetch(`${base}/api/years/2027/paychecks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adviceDate: '2027-01-29',
        fedTaxableCents: 2050000,
        fedWithheldCents: 290000,
        grossCents: 2150000,
        otPremiumCents: 60000,
        savedCents: 82000,
      }),
    });
    assert.equal(second.status, 201);

    const interest = await fetch(`${base}/api/years/2027/other-items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: '2027-02-01',
        type: 'interest',
        amountCents: 25000,
      }),
    });
    assert.equal(interest.status, 201);
    const otherIncome = await fetch(`${base}/api/years/2027/other-items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: '2027-02-02',
        type: 'other_income',
        amountCents: 75000,
      }),
    });
    assert.equal(otherIncome.status, 201);

    const settings = await fetch(`${base}/api/years/2027`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payPeriodsPerYear: 4 }),
    });
    assert.equal(settings.status, 200);

    const ytdRes = await fetch(`${base}/api/years/2027?mode=ytd`);
    const ytd = await ytdRes.json();
    assert.equal(ytd.picture.mode, 'ytd');
    assert.equal(ytd.picture.grossTaxableIncomeCents, 4150000);
    assert.equal(ytd.picture.overtimeDeductionCents, 150000);
    assert.equal(ytd.picture.taxableIncomeCents, 2340000);
    assert.deepEqual(ytd.picture.paycheckTotals, {
      fedTaxableCents: 4050000,
      fedWithheldCents: 570000,
      grossCents: 4250000,
      savedCents: 162000,
    });

    const projectedRes = await fetch(`${base}/api/years/2027?mode=projected`);
    const projected = await projectedRes.json();
    assert.equal(projected.picture.mode, 'projected');
    assert.equal(projected.picture.grossTaxableIncomeCents, 8200000);
    assert.equal(projected.picture.overtimeDeductionCents, 300000);
    assert.equal(projected.picture.taxableIncomeCents, 6240000);
    assert.deepEqual(projected.picture.paycheckTotals, ytd.picture.paycheckTotals);

    const listed = await fetch(`${base}/api/years/2027/paychecks`);
    const paychecksBody = await listed.json();
    assert.equal(paychecksBody.paychecks.length, 2);
    assert.deepEqual(paychecksBody.totals, ytd.picture.paycheckTotals);

    const ytd1040 = ytd.picture.form1040;
    assert.equal(ytd1040.totalIncomeCents, 4150000);
    assert.equal(ytd1040.agiCents, 4150000);
    assert.equal(ytd1040.taxableIncomeCents, 2340000);
    assert.equal(ytd1040.overtimeDeductionCents, 150000);
    const ytdSliceTax = ytd1040.bracketSlices.reduce((sum, slice) => sum + slice.taxCents, 0);
    assert.equal(ytdSliceTax, ytd1040.bracketTaxTotalCents);
    assert.equal(ytd1040.bracketTaxTotalCents, ytd1040.incomeTaxBeforeCreditsCents);
    assert.equal(
      ytd1040.totalFederalLiabilityCents,
      ytd1040.incomeTaxCents + ytd1040.additionalMedicareTaxCents
    );
    assert.equal(
      ytd1040.totalPaidCents,
      ytd1040.fedWithheldCents + ytd1040.additionalMedicareWithheldCents + ytd1040.quarterlyPaidCents
    );

    const projected1040 = projected.picture.form1040;
    assert.equal(projected1040.totalIncomeCents, 8200000);
    assert.equal(projected1040.taxableIncomeCents, 6240000);
    const projectedSliceTax = projected1040.bracketSlices.reduce(
      (sum, slice) => sum + slice.taxCents,
      0
    );
    assert.equal(projectedSliceTax, projected1040.bracketTaxTotalCents);
    assert.equal(projected1040.bracketTaxTotalCents, projected1040.incomeTaxBeforeCreditsCents);
    assert.equal(
      projected1040.totalFederalLiabilityCents,
      projected1040.incomeTaxCents + projected1040.additionalMedicareTaxCents
    );
  });

  it('round-trips charitable deductions and applies the AGI floor in YTD and Projected', async () => {
    const paycheck = await fetch(`${base}/api/years/2028/paychecks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adviceDate: '2028-01-15',
        fedTaxableCents: 20000000,
        fedWithheldCents: 3000000,
        grossCents: 20000000,
        savedCents: 0,
      }),
    });
    assert.equal(paycheck.status, 201);

    const settings = await fetch(`${base}/api/years/2028`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payPeriodsPerYear: 2, useSalesTaxTable: false }),
    });
    assert.equal(settings.status, 200);

    const created = await fetch(`${base}/api/years/2028/deductions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: '2028-02-01',
        category: 'charitable',
        amountCents: 1500000,
        note: 'synthetic tithing',
      }),
    });
    assert.equal(created.status, 201);
    const saved = await created.json();
    assert.equal(saved.category, 'charitable');
    assert.equal(saved.amountCents, 1500000);

    const edited = await fetch(`${base}/api/deductions/${saved.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: '2028-02-02',
        category: 'charitable',
        amountCents: 1500000,
        note: 'synthetic tithing edited',
      }),
    });
    assert.equal(edited.status, 200);
    const editedBody = await edited.json();
    assert.equal(editedBody.category, 'charitable');
    assert.equal(editedBody.note, 'synthetic tithing edited');

    const ytdRes = await fetch(`${base}/api/years/2028?mode=ytd`);
    const ytd = await ytdRes.json();
    assert.equal(ytd.deductions.length, 1);
    assert.equal(ytd.deductions[0].category, 'charitable');
    assert.equal(ytd.picture.agiCents, 20000000);
    assert.equal(ytd.picture.charitablePaidCents, 1500000);
    assert.equal(ytd.picture.charitableFloorCents, 100000);
    assert.equal(ytd.picture.charitableCapCents, 12000000);
    assert.equal(ytd.picture.charitableAllowedCents, 1400000);
    assert.equal(ytd.picture.charitableAgiFloorRate, 500);
    assert.equal(ytd.picture.itemizedCents, 1400000);
    assert.equal(ytd.picture.form1040.charitablePaidCents, 1500000);
    assert.equal(ytd.picture.form1040.charitableFloorCents, 100000);
    assert.equal(ytd.picture.form1040.charitableAllowedCents, 1400000);
    assert.equal(ytd.picture.form1040.itemizedCents, 1400000);

    const projectedRes = await fetch(`${base}/api/years/2028?mode=projected`);
    const projected = await projectedRes.json();
    assert.equal(projected.picture.mode, 'projected');
    assert.equal(projected.picture.agiCents, 40000000);
    assert.equal(projected.picture.charitablePaidCents, 1500000);
    assert.equal(projected.picture.charitableFloorCents, 200000);
    assert.equal(projected.picture.charitableCapCents, 24000000);
    assert.equal(projected.picture.charitableAllowedCents, 1300000);
    assert.equal(projected.picture.itemizedCents, 1300000);
    assert.equal(projected.picture.form1040.charitableAllowedCents, 1300000);
    assert.equal(projected.picture.form1040.itemizedCents, 1300000);

    const rejected = await fetch(`${base}/api/years/2028/deductions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: '2028-02-03',
        category: 'not_a_category',
        amountCents: 100,
      }),
    });
    assert.equal(rejected.status, 400);
  });
});
