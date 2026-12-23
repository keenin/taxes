'use strict';

const RATE_SCALE = 100000n;

function assertInteger(value, label) {
  if (typeof value === 'bigint') return value;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`${label || 'value'} must be an integer`);
  }
  return BigInt(value);
}

function toBigInt(value, label) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return BigInt(value.trim());
  throw new Error(`${label || 'value'} must be an integer`);
}

function toSafeNumber(value) {
  const n = typeof value === 'bigint' ? value : BigInt(value);
  if (n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error('integer overflow');
  }
  return Number(n);
}

/**
 * Deterministic half-up rounding of num/den using BigInt.
 * Halfway cases round away from zero.
 */
function roundHalfUpDiv(num, den) {
  const n = toBigInt(num, 'numerator');
  const d = toBigInt(den, 'denominator');
  if (d === 0n) throw new Error('division by zero');
  const negative = (n < 0n) !== (d < 0n);
  const absN = n < 0n ? -n : n;
  const absD = d < 0n ? -d : d;
  const q = absN / absD;
  const r = absN % absD;
  const rounded = r * 2n >= absD ? q + 1n : q;
  return negative ? -rounded : rounded;
}

function applyRate(cents, rateScaled) {
  return roundHalfUpDiv(toBigInt(cents, 'cents') * toBigInt(rateScaled, 'rate'), RATE_SCALE);
}

function maxBig(a, b) {
  return a > b ? a : b;
}

function minBig(a, b) {
  return a < b ? a : b;
}

function clampNonNegative(value) {
  const n = toBigInt(value);
  return n < 0n ? 0n : n;
}

/**
 * Parse a decimal money string directly to integer cents.
 * Accepts "1,234.56", "$1,234.56", ".00", "1234", "-12.3".
 * Never uses floating-point conversion.
 */
function parseMoneyToCents(input) {
  if (input === null || input === undefined) {
    throw new Error('money value is required');
  }
  if (typeof input === 'number') {
    throw new Error('money must be parsed from a decimal string, not a number');
  }
  let s = String(input).trim();
  if (s === '') throw new Error('money value is empty');
  s = s.replace(/[$,\s]/g, '');
  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith('-')) {
    negative = true;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  if (s === '' || s === '.') throw new Error(`invalid money value: ${input}`);
  if (!/^\d*\.?\d*$/.test(s) || s === '.') {
    throw new Error(`invalid money value: ${input}`);
  }
  const parts = s.split('.');
  if (parts.length > 2) throw new Error(`invalid money value: ${input}`);
  const wholeRaw = parts[0] === '' ? '0' : parts[0];
  if (!/^\d+$/.test(wholeRaw)) throw new Error(`invalid money value: ${input}`);
  let frac = parts.length === 2 ? parts[1] : '';
  if (frac.length === 0) frac = '00';
  let extra = '';
  if (frac.length > 2) {
    extra = frac.slice(2);
    frac = frac.slice(0, 2);
  } else if (frac.length === 1) {
    frac = `${frac}0`;
  }
  let cents = BigInt(wholeRaw) * 100n + BigInt(frac);
  if (extra.length > 0) {
    const firstExtra = extra[0];
    if (firstExtra >= '5') cents += 1n;
  }
  if (negative) cents = -cents;
  return cents;
}

/**
 * Parse a percent string to a scaled rate (100000 = 100%).
 * "18" -> 18000, "18.5" -> 18500, "0.807" -> 807, "6.2" -> 6200.
 */
function parsePercentToRate(input) {
  if (typeof input === 'number') {
    throw new Error('rate must be parsed from a decimal string, not a number');
  }
  let s = String(input).trim().replace(/%/g, '').replace(/,/g, '');
  if (s === '') throw new Error('rate is empty');
  let negative = false;
  if (s.startsWith('-')) {
    negative = true;
    s = s.slice(1);
  }
  if (!/^\d*\.?\d*$/.test(s) || s === '.' || s === '') {
    throw new Error(`invalid rate: ${input}`);
  }
  const parts = s.split('.');
  const wholeRaw = parts[0] === '' ? '0' : parts[0];
  let frac = parts.length === 2 ? parts[1] : '';
  // percent * 1000 = scaled rate; keep 3 decimal places of a percent (0.001% = 1)
  while (frac.length < 3) frac += '0';
  let extra = '';
  if (frac.length > 3) {
    extra = frac.slice(3);
    frac = frac.slice(0, 3);
  }
  let rate = BigInt(wholeRaw) * 1000n + BigInt(frac);
  if (extra.length > 0 && extra[0] >= '5') rate += 1n;
  if (negative) rate = -rate;
  return rate;
}

function formatCents(cents) {
  let n = toBigInt(cents, 'cents');
  const negative = n < 0n;
  if (negative) n = -n;
  const dollars = n / 100n;
  const rem = n % 100n;
  const grouped = dollars.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = rem.toString().padStart(2, '0');
  return `${negative ? '-' : ''}${grouped}.${frac}`;
}

function formatRatePercent(rateScaled) {
  let n = toBigInt(rateScaled, 'rate');
  const negative = n < 0n;
  if (negative) n = -n;
  const whole = n / 1000n;
  const frac = n % 1000n;
  let fracStr = frac.toString().padStart(3, '0').replace(/0+$/, '');
  const body = fracStr ? `${whole.toString()}.${fracStr}` : whole.toString();
  return `${negative ? '-' : ''}${body}%`;
}

function centsFromUnknown(value) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isInteger(value)) return BigInt(value);
  if (typeof value === 'string') return parseMoneyToCents(value);
  throw new Error('unable to read cents');
}

module.exports = {
  RATE_SCALE,
  assertInteger,
  toBigInt,
  toSafeNumber,
  roundHalfUpDiv,
  applyRate,
  maxBig,
  minBig,
  clampNonNegative,
  parseMoneyToCents,
  parsePercentToRate,
  formatCents,
  formatRatePercent,
  centsFromUnknown,
};
