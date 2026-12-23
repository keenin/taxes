'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parsePaystubText, ytdCrossCheck } = require('../src/paystub-parser');
const os = require('os');
const { pdfToText, pdfToTextFromDataDir } = require('../src/pdf');
const { buildSimplePdf } = require('./helpers');

const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic-paystub.txt'), 'utf8');

describe('synthetic Boeing PeopleSoft pay stub parser', () => {
  it('extracts header, current, and YTD fields as integer cents', () => {
    const parsed = parsePaystubText(fixture);
    assert.equal(parsed.header.adviceDate, '2026-01-16');
    assert.equal(parsed.header.payBeginDate, '2026-01-04');
    assert.equal(parsed.header.payEndDate, '2026-01-17');
    assert.equal(parsed.header.adviceNumber, '100001');
    assert.equal(parsed.current.totalGrossCents, 450000);
    assert.equal(parsed.current.fedTaxableGrossCents, 440000);
    assert.equal(parsed.current.fedWithholdingCents, 62000);
    assert.equal(parsed.current.fedSocialSecCents, 27900);
    assert.equal(parsed.current.fedMedicareCents, 6525);
    assert.equal(parsed.current.fedAddlMedCents, 0);
    assert.equal(parsed.current.waFliEeCents, 1000);
    assert.equal(parsed.current.waMliEeCents, 2632);
    assert.equal(parsed.current.waIndustrialCents, 450);
    assert.equal(parsed.current.overtimeCents, 30000);
    assert.equal(parsed.current.doubleTimeCents, 20000);
    assert.equal(parsed.current.netPayCents, 329493);
    assert.equal(parsed.ytd.fedWithholdingCents, 62000);
  });

  it('warns when YTD totals imply a skipped paycheck', () => {
    const parsed = parsePaystubText(fixture);
    parsed.ytd.totalGrossCents = 900000;
    parsed.ytd.fedTaxableGrossCents = 880000;
    parsed.ytd.fedWithholdingCents = 124000;
    const warnings = ytdCrossCheck([], parsed);
    assert.ok(warnings.length >= 3);
    assert.match(warnings[0].message, /skipped/);
  });

  it('parses a synthetic PDF through pdftotext -layout', async () => {
    const pdf = buildSimplePdf(fixture);
    const text = await pdfToText(pdf);
    const parsed = parsePaystubText(text);
    assert.equal(parsed.header.adviceNumber, '100001');
    assert.equal(parsed.current.fedTaxableGrossCents, 440000);
    assert.equal(parsed.current.fedWithholdingCents, 62000);
  });

  it('can parse using a temporary file under DATA_DIR', async () => {
    const pdf = buildSimplePdf(fixture);
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taxes-pdf-'));
    try {
      const text = await pdfToTextFromDataDir(pdf, dataDir);
      const parsed = parsePaystubText(text);
      assert.equal(parsed.header.adviceNumber, '100001');
      assert.equal(fs.existsSync(path.join(dataDir, 'tmp')) && fs.readdirSync(path.join(dataDir, 'tmp')).length === 0, true);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
