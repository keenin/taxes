'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ENGINE_FILES = [
  'src/money.js',
  'src/tax-engine.js',
  'src/paystub-parser.js',
  'src/paystub-batch.js',
  'src/tax-config.js',
];

describe('zero floating-point math in the engine', () => {
  it('does not use parseFloat, Math.round, or toFixed in engine files', () => {
    for (const rel of ENGINE_FILES) {
      const text = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
      assert.equal(text.includes('parseFloat'), false, `${rel} uses parseFloat`);
      assert.equal(text.includes('Math.round'), false, `${rel} uses Math.round`);
      assert.equal(text.includes('toFixed'), false, `${rel} uses toFixed`);
      assert.equal(/\*\s*100\b/.test(text) && text.includes('parseFloat'), false);
    }
  });

  it('stores tax-year thresholds as integers', () => {
    for (const year of ['2026', '2027']) {
      const config = JSON.parse(
        fs.readFileSync(path.join(__dirname, '..', 'config', 'tax-years', `${year}.json`), 'utf8')
      );
      const walk = (value, trail) => {
        if (Array.isArray(value)) value.forEach((v, i) => walk(v, `${trail}[${i}]`));
        else if (value && typeof value === 'object') {
          for (const [k, v] of Object.entries(value)) walk(v, `${trail}.${k}`);
        } else if (typeof value === 'number') {
          assert.equal(Number.isInteger(value), true, `${year} ${trail} is not an integer`);
        }
      };
      walk(config, year);
    }
  });
});
