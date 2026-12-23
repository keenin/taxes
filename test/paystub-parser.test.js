'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parsePaystubText, ytdCrossCheck } = require('../src/paystub-parser');
const os = require('os');
const { pdfToText, pdfToTextFromDataDir, pdfToTextFromStdin } = require('../src/pdf');
const { buildSimplePdf } = require('./helpers');

const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'synthetic-paystub.txt'), 'utf8');
const boeingFixture = fs.readFileSync(
  path.join(__dirname, 'fixtures', 'synthetic-boeing-peoplesoft.txt'),
  'utf8'
);
const offcycleFixture = fs.readFileSync(
  path.join(__dirname, 'fixtures', 'synthetic-boeing-offcycle.txt'),
  'utf8'
);
const addendumPage = [
  'ADDENDUM',
  'Advice Date:                                       11/26/2026',
  'Advice #:                                          123456789',
  'Direct Deposit Advice',
  'Account ending 0000',
  '',
].join('\n');

function assertBoeingParsed(parsed) {
  assert.equal(parsed.header.adviceDate, '2026-11-26');
  assert.equal(parsed.header.payBeginDate, '2026-11-06');
  assert.equal(parsed.header.payEndDate, '2026-11-19');
  assert.equal(parsed.header.adviceNumber, '123456789');
  assert.equal(parsed.current.totalGrossCents, 603800);
  assert.equal(parsed.current.fedTaxableGrossCents, 551800);
  assert.equal(parsed.current.totalTaxesCents, 16485);
  assert.equal(parsed.current.totalDeductionsCents, 99500);
  assert.equal(parsed.current.netPayCents, 487815);
  assert.equal(parsed.current.fedWithholdingCents, 0);
  assert.equal(parsed.current.fedSocialSecCents, 0);
  assert.equal(parsed.current.fedMedicareCents, 11025);
  assert.equal(parsed.current.fedAddlMedCents, 4510);
  assert.equal(parsed.current.waIndustrialCents, 950);
  assert.equal(parsed.current.waFliEeCents, 0);
  assert.equal(parsed.current.waMliEeCents, 0);
  assert.equal(parsed.current.overtimeCents, 45000);
  assert.equal(parsed.current.doubleTimeCents, 40000);
  assert.equal(parsed.ytd.totalGrossCents, 18540000);
  assert.equal(parsed.ytd.fedTaxableGrossCents, 17210000);
  assert.equal(parsed.ytd.totalTaxesCents, 2528950);
  assert.equal(parsed.ytd.totalDeductionsCents, 2250000);
  assert.equal(parsed.ytd.netPayCents, 13761050);
  assert.equal(parsed.ytd.fedWithholdingCents, 980025);
  assert.equal(parsed.ytd.fedSocialSecCents, 1143900);
  assert.equal(parsed.ytd.fedMedicareCents, 245050);
}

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

  it('parses the side-by-side Boeing PeopleSoft layout including .00 amounts', () => {
    const parsed = parsePaystubText(boeingFixture);
    assertBoeingParsed(parsed);
  });

  it('parses Check Date / Check # off-cycle stubs and leading-dot amounts', () => {
    const parsed = parsePaystubText(offcycleFixture);
    assert.equal(parsed.header.adviceDate, '2026-10-09');
    assert.equal(parsed.header.payBeginDate, '2026-10-04');
    assert.equal(parsed.header.payEndDate, '2026-10-04');
    assert.equal(parsed.header.adviceNumber, '098765432');
    assert.equal(parsed.current.totalGrossCents, 1850);
    assert.equal(parsed.current.fedTaxableGrossCents, 1850);
    assert.equal(parsed.current.totalTaxesCents, 578);
    assert.equal(parsed.current.totalDeductionsCents, 1272);
    assert.equal(parsed.current.netPayCents, 0);
    assert.equal(parsed.current.fedWithholdingCents, 420);
    assert.equal(parsed.current.fedSocialSecCents, 115);
    assert.equal(parsed.current.fedMedicareCents, 27);
    assert.equal(parsed.current.waFliEeCents, 11);
    assert.equal(parsed.current.waMliEeCents, 5);
    assert.equal(parsed.current.waIndustrialCents, 0);
    assert.equal(parsed.ytd.fedWithholdingCents, 1020050);
    assert.equal(parsed.ytd.fedMedicareCents, 210040);
    assert.equal(parsed.ytd.waFliEeCents, 90025);
    assert.equal(parsed.ytd.waMliEeCents, 45010);
    assert.equal(parsed.ytd.waIndustrialCents, 15000);
    assert.equal(parsed.ytd.netPayCents, 11639875);
    assert.equal(Number.isInteger(parsed.current.fedMedicareCents), true);
    assert.equal(Number.isInteger(parsed.current.netPayCents), true);
    assert.equal(Number.isInteger(parsed.current.waIndustrialCents), true);
  });

  it('still prefers Advice Date and Advice # when both advice and check labels exist', () => {
    const mixed = `${boeingFixture}\nCheck Date: 01/01/2099\nCheck #: 000000001\n`;
    const parsed = parsePaystubText(mixed);
    assertBoeingParsed(parsed);
  });

  it('parses a Check Date off-cycle PDF through pdftotext -layout', async () => {
    const pdf = buildSimplePdf(offcycleFixture);
    const text = await pdfToText(pdf);
    const parsed = parsePaystubText(text);
    assert.equal(parsed.header.adviceDate, '2026-10-09');
    assert.equal(parsed.header.adviceNumber, '098765432');
    assert.equal(parsed.current.fedWithholdingCents, 420);
    assert.equal(parsed.current.fedMedicareCents, 27);
    assert.equal(parsed.current.netPayCents, 0);
    assert.equal(parsed.current.waIndustrialCents, 0);
  });

  it('keeps page 1 values when an ADDENDUM page repeats advice headers', () => {
    const parsed = parsePaystubText(`${boeingFixture}\f${addendumPage}`);
    assertBoeingParsed(parsed);
  });

  it('does not let a later ADDENDUM page overwrite page 1 totals', () => {
    const decoy = [
      'ADDENDUM',
      'Advice Date:                                       12/31/2099',
      'Advice #:                                          999999999',
      'TOTAL GROSS                            1.00            1.00',
      'FED TAXABLE GROSS                      1.00            1.00',
      'Fed Withholdng                         1.00            1.00',
      'NET PAY                                1.00            1.00',
      '',
    ].join('\n');
    const parsed = parsePaystubText(`${boeingFixture}\f${decoy}`);
    assertBoeingParsed(parsed);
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

  it('parses a wide side-by-side Boeing PDF through pdftotext -layout', async () => {
    const pdf = buildSimplePdf(`${boeingFixture}\f${addendumPage}`);
    const fromFileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taxes-pdf-'));
    try {
      const fileText = await pdfToTextFromDataDir(pdf, fromFileDir);
      assertBoeingParsed(parsePaystubText(fileText));
      const stdinText = await pdfToTextFromStdin(pdf);
      assertBoeingParsed(parsePaystubText(stdinText));
      assert.equal(
        fs.existsSync(path.join(fromFileDir, 'tmp')) && fs.readdirSync(path.join(fromFileDir, 'tmp')).length === 0,
        true
      );
    } finally {
      fs.rmSync(fromFileDir, { recursive: true, force: true });
    }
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
