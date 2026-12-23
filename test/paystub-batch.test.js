'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parsePaystubText } = require('../src/paystub-parser');
const { preparePaystubBatch } = require('../src/paystub-batch');

function itemFromFixture(name, filename) {
  const text = fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
  const parsed = parsePaystubText(text);
  return {
    filename,
    parsed,
    year: 2026,
    paycheck: {
      year: 2026,
      adviceNumber: parsed.header.adviceNumber,
      adviceDate: parsed.header.adviceDate,
      grossCents: parsed.current.totalGrossCents,
      fedTaxableCents: parsed.current.fedTaxableGrossCents,
      fedWithheldCents: parsed.current.fedWithholdingCents,
    },
  };
}

describe('pay stub batch sorting and Advice # deduplication', () => {
  it('sorts by Advice Date then Advice # and flags saved and in-batch duplicates', () => {
    const first = itemFromFixture('synthetic-paystub.txt', 'later-upload-first.pdf');
    const second = itemFromFixture('synthetic-paystub-later.txt', 'earlier-upload-second.pdf');
    const duplicate = itemFromFixture('synthetic-paystub.txt', 'duplicate.pdf');
    const prepared = preparePaystubBatch([second, duplicate, first], {
      2026: [{ adviceNumber: '100099', grossCents: 0, fedTaxableCents: 0, fedWithheldCents: 0 }],
    });

    assert.deepEqual(
      prepared.map((item) => item.paycheck.adviceNumber),
      ['100001', '100001', '100002']
    );
    assert.equal(prepared[0].include, true);
    assert.equal(prepared[1].duplicateBatch, true);
    assert.equal(prepared[1].include, false);
    assert.equal(prepared[2].include, true);
    assert.equal(prepared[2].warnings.length, 0);
  });

  it('runs the YTD cross-check against the chronological included sequence', () => {
    const first = itemFromFixture('synthetic-paystub.txt', 'a.pdf');
    const second = itemFromFixture('synthetic-paystub-later.txt', 'b.pdf');
    const reversed = preparePaystubBatch([second, first], { 2026: [] });
    assert.equal(reversed[0].paycheck.adviceDate, '2026-01-16');
    assert.equal(reversed[1].paycheck.adviceDate, '2026-01-30');
    assert.equal(reversed[0].warnings.length, 0);
    assert.equal(reversed[1].warnings.length, 0);

    const skippedFirst = preparePaystubBatch(
      [
        { ...first, include: false },
        { ...second, include: true },
      ],
      { 2026: [] }
    );
    const later = skippedFirst.find((item) => item.paycheck.adviceNumber === '100002');
    assert.ok(later.warnings.some((warning) => /skipped/.test(warning.message)));
  });

  it('flags an Advice # that is already saved', () => {
    const first = itemFromFixture('synthetic-paystub.txt', 'saved.pdf');
    const prepared = preparePaystubBatch([first], {
      2026: [{ adviceNumber: '100001', grossCents: 450000, fedTaxableCents: 440000, fedWithheldCents: 62000 }],
    });
    assert.equal(prepared[0].duplicateSaved, true);
    assert.equal(prepared[0].include, false);
    assert.match(prepared[0].warnings[0].message, /already saved/);
  });
});
