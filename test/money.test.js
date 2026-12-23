'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseMoneyToCents,
  parsePercentToRate,
  roundHalfUpDiv,
  applyRate,
  formatCents,
} = require('../src/money');

describe('integer money math', () => {
  it('parses decimal strings directly to cents', () => {
    assert.equal(parseMoneyToCents('1,234.56'), 123456n);
    assert.equal(parseMoneyToCents('$1,234.56'), 123456n);
    assert.equal(parseMoneyToCents('.00'), 0n);
    assert.equal(parseMoneyToCents('.05'), 5n);
    assert.equal(parseMoneyToCents('.11'), 11n);
    assert.equal(parseMoneyToCents('.27'), 27n);
    assert.equal(parseMoneyToCents('.50'), 50n);
    assert.equal(parseMoneyToCents('-.00'), 0n);
    assert.equal(parseMoneyToCents('0'), 0n);
    assert.equal(parseMoneyToCents('12.3'), 1230n);
    assert.equal(parseMoneyToCents('-12.30'), -1230n);
  });

  it('rejects numeric floats', () => {
    assert.throws(() => parseMoneyToCents(12.34), /decimal string/);
  });

  it('parses percents to scaled rates', () => {
    assert.equal(parsePercentToRate('18'), 18000n);
    assert.equal(parsePercentToRate('18.5'), 18500n);
    assert.equal(parsePercentToRate('6.2'), 6200n);
    assert.equal(parsePercentToRate('0.9'), 900n);
    assert.equal(parsePercentToRate('0.807'), 807n);
    assert.equal(parsePercentToRate('0.58'), 580n);
  });

  it('rounds half up with BigInt', () => {
    assert.equal(roundHalfUpDiv(1n, 2n), 1n);
    assert.equal(roundHalfUpDiv(1n, 3n), 0n);
    assert.equal(roundHalfUpDiv(2n, 3n), 1n);
    assert.equal(roundHalfUpDiv(5n, 2n), 3n);
    assert.equal(roundHalfUpDiv(-1n, 2n), -1n);
  });

  it('applies scaled rates with half-up rounding', () => {
    assert.equal(applyRate(10000n, 18000n), 1800n);
    assert.equal(applyRate(1n, 50000n), 1n);
    assert.equal(formatCents(123456n), '1,234.56');
  });
});
