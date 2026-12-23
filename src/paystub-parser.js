'use strict';

const { parseMoneyToCents, toSafeNumber, formatCents } = require('./money');

// Require exactly two decimal places so rates like 75.000000 and hours like 72.0
// are not treated as money. Allow leading-dot amounts such as .00 and .50.
const MONEY_RE = /\(?-?\$?(?:\d{1,3}(?:,\d{3})+|\d+)?\.\d{2}(?!\d)\)?/g;

const TAX_LINE_LABELS = [
  'Fed Medicare',
  'Fed Addl Med',
  'Fed Withholdng',
  'Fed Withholding',
  'Fed Social Sec',
  'WA WA INDUSTRIAL',
  'WA INDUSTRIAL',
  'WA FLI/EE',
  'WA MLI/EE',
];

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitLines(text) {
  return String(text).split(/\f|\r?\n/);
}

function normalizeDate(value) {
  if (!value) return null;
  const m = String(value).trim().match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (!m) {
    const iso = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : null;
  }
  let year = Number(m[3]);
  if (year < 100) year += 2000;
  const month = m[1].padStart(2, '0');
  const day = m[2].padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function extractHeaderValue(text, labels) {
  const pages = String(text).split('\f');
  const sources = pages[0] ? [pages[0], text] : [text];
  for (const source of sources) {
    for (const label of labels) {
      const re = new RegExp(`${escapeRegExp(label)}\\s*[:#]?\\s*([^\\n\\f]+)`, 'i');
      const match = source.match(re);
      if (!match) continue;
      const rest = match[1].trim();
      if (/date/i.test(label)) {
        const date = rest.match(/\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|\d{4}-\d{2}-\d{2}/);
        if (date) return date[0];
      }
      const first = rest.split(/\s{2,}/)[0].trim();
      if (first) return first;
    }
  }
  return null;
}

function moneyTokens(line) {
  return String(line).match(MONEY_RE) || [];
}

function centsOrZero(token) {
  if (!token) return 0;
  return toSafeNumber(parseMoneyToCents(token));
}

function amountsFromTokens(tokens) {
  if (!tokens.length) return null;
  const current = centsOrZero(tokens.length > 1 ? tokens[tokens.length - 2] : tokens[0]);
  const ytd = centsOrZero(tokens[tokens.length - 1]);
  return { current, ytd };
}

function splitEarningsAndTaxes(line) {
  const lower = line.toLowerCase();
  let cut = -1;
  for (const label of TAX_LINE_LABELS) {
    const idx = lower.indexOf(label.toLowerCase());
    if (idx !== -1 && (cut === -1 || idx < cut)) cut = idx;
  }
  if (cut === -1) return { left: line, right: '', sideBySide: false };
  return { left: line.slice(0, cut), right: line.slice(cut), sideBySide: true };
}

function findLabeledAmounts(text, labels) {
  const lines = splitLines(text);
  for (const line of lines) {
    for (const label of labels) {
      const idx = line.toLowerCase().indexOf(label.toLowerCase());
      if (idx === -1) continue;
      const after = line.slice(idx + label.length);
      const parsed = amountsFromTokens(moneyTokens(after));
      if (!parsed) continue;
      return { ...parsed, line };
    }
  }
  return { current: 0, ytd: 0, line: null };
}

function findEarningsAmounts(text, labels) {
  const lines = splitLines(text);
  for (const line of lines) {
    const { left, sideBySide } = splitEarningsAndTaxes(line);
    for (const label of labels) {
      const idx = left.toLowerCase().indexOf(label.toLowerCase());
      if (idx === -1) continue;
      const tokens = moneyTokens(left.slice(idx + label.length));
      if (!tokens.length) continue;
      if (sideBySide) {
        const current = centsOrZero(tokens[tokens.length - 1]);
        return { current, ytd: current, line };
      }
      const parsed = amountsFromTokens(tokens);
      return { ...parsed, line };
    }
  }
  return { current: 0, ytd: 0, line: null };
}

function parseSummaryBlock(text) {
  const lines = splitLines(text);
  for (let i = 0; i < lines.length; i += 1) {
    const header = lines[i];
    if (!/TOTAL GROSS/i.test(header) || !/NET PAY/i.test(header)) continue;
    let currentTokens = null;
    let ytdTokens = null;
    for (let j = i + 1; j < Math.min(i + 8, lines.length); j += 1) {
      const line = lines[j];
      const tokens = moneyTokens(line);
      if (!currentTokens && /^\s*Current\b/i.test(line) && tokens.length >= 5) {
        currentTokens = tokens;
      } else if (!ytdTokens && /^\s*YTD\b/i.test(line) && tokens.length >= 5) {
        ytdTokens = tokens;
      }
    }
    if (currentTokens && ytdTokens) {
      return {
        totalGross: { current: centsOrZero(currentTokens[0]), ytd: centsOrZero(ytdTokens[0]) },
        fedTaxable: { current: centsOrZero(currentTokens[1]), ytd: centsOrZero(ytdTokens[1]) },
        totalTaxes: { current: centsOrZero(currentTokens[2]), ytd: centsOrZero(ytdTokens[2]) },
        totalDeductions: { current: centsOrZero(currentTokens[3]), ytd: centsOrZero(ytdTokens[3]) },
        netPay: { current: centsOrZero(currentTokens[4]), ytd: centsOrZero(ytdTokens[4]) },
      };
    }
  }
  return null;
}

function parsePaystubText(text) {
  if (!text || !String(text).trim()) {
    throw new Error('pay stub text is empty');
  }
  const adviceDateRaw = extractHeaderValue(text, ['Advice Date', 'Check Date']);
  const payBeginRaw = extractHeaderValue(text, ['Pay Begin Date', 'Pay Begin']);
  const payEndRaw = extractHeaderValue(text, ['Pay End Date', 'Pay End']);
  const adviceNumber = extractHeaderValue(text, [
    'Advice #',
    'Advice Number',
    'Advice No',
    'Check #',
    'Check Number',
    'Check No',
  ]);

  const summary = parseSummaryBlock(text);
  const totalGross = summary ? summary.totalGross : findLabeledAmounts(text, ['TOTAL GROSS']);
  const fedTaxable = summary ? summary.fedTaxable : findLabeledAmounts(text, ['FED TAXABLE GROSS']);
  const totalTaxes = summary ? summary.totalTaxes : findLabeledAmounts(text, ['TOTAL TAXES']);
  const totalDeductions = summary ? summary.totalDeductions : findLabeledAmounts(text, ['TOTAL DEDUCTIONS']);
  const netPay = summary ? summary.netPay : findLabeledAmounts(text, ['NET PAY']);
  const fedWithholding = findLabeledAmounts(text, ['Fed Withholdng', 'Fed Withholding']);
  const fedSocialSec = findLabeledAmounts(text, ['Fed Social Sec']);
  const fedMedicare = findLabeledAmounts(text, ['Fed Medicare']);
  const fedAddlMed = findLabeledAmounts(text, ['Fed Addl Med']);
  const waFli = findLabeledAmounts(text, ['WA FLI/EE']);
  const waMli = findLabeledAmounts(text, ['WA MLI/EE']);
  const waIndustrial = findLabeledAmounts(text, ['WA WA INDUSTRIAL', 'WA INDUSTRIAL']);
  const overtime = findEarningsAmounts(text, ['Overtime']);
  const doubleTime = findEarningsAmounts(text, ['Double Time']);

  const parsed = {
    header: {
      adviceDate: normalizeDate(adviceDateRaw),
      payBeginDate: normalizeDate(payBeginRaw),
      payEndDate: normalizeDate(payEndRaw),
      adviceNumber: adviceNumber ? adviceNumber.replace(/[^A-Za-z0-9\-]/g, '') : null,
    },
    current: {
      totalGrossCents: totalGross.current,
      fedTaxableGrossCents: fedTaxable.current,
      totalTaxesCents: totalTaxes.current,
      totalDeductionsCents: totalDeductions.current,
      netPayCents: netPay.current,
      fedWithholdingCents: fedWithholding.current,
      fedSocialSecCents: fedSocialSec.current,
      fedMedicareCents: fedMedicare.current,
      fedAddlMedCents: fedAddlMed.current,
      waFliEeCents: waFli.current,
      waMliEeCents: waMli.current,
      waIndustrialCents: waIndustrial.current,
      overtimeCents: overtime.current,
      doubleTimeCents: doubleTime.current,
    },
    ytd: {
      totalGrossCents: totalGross.ytd,
      fedTaxableGrossCents: fedTaxable.ytd,
      totalTaxesCents: totalTaxes.ytd,
      totalDeductionsCents: totalDeductions.ytd,
      netPayCents: netPay.ytd,
      fedWithholdingCents: fedWithholding.ytd,
      fedSocialSecCents: fedSocialSec.ytd,
      fedMedicareCents: fedMedicare.ytd,
      fedAddlMedCents: fedAddlMed.ytd,
      waFliEeCents: waFli.ytd,
      waMliEeCents: waMli.ytd,
      waIndustrialCents: waIndustrial.ytd,
      overtimeCents: overtime.ytd,
      doubleTimeCents: doubleTime.ytd,
    },
  };

  if (!parsed.header.adviceDate) {
    throw new Error('Could not read Advice Date or Check Date from this pay stub.');
  }
  if (!parsed.current.totalGrossCents && !parsed.current.fedTaxableGrossCents) {
    throw new Error('Could not read TOTAL GROSS or FED TAXABLE GROSS from this pay stub.');
  }
  return parsed;
}

function ytdCrossCheck(existingPaychecks, parsed) {
  const warnings = [];
  const sum = (field) => existingPaychecks.reduce((acc, row) => acc + (row[field] || 0), 0);
  const checks = [
    {
      label: 'TOTAL GROSS',
      existing: sum('grossCents'),
      current: parsed.current.totalGrossCents,
      ytd: parsed.ytd.totalGrossCents,
    },
    {
      label: 'FED TAXABLE GROSS',
      existing: sum('fedTaxableCents'),
      current: parsed.current.fedTaxableGrossCents,
      ytd: parsed.ytd.fedTaxableGrossCents,
    },
    {
      label: 'Fed Withholding',
      existing: sum('fedWithheldCents'),
      current: parsed.current.fedWithholdingCents,
      ytd: parsed.ytd.fedWithholdingCents,
    },
  ];
  for (const check of checks) {
    const combined = check.existing + check.current;
    if (combined !== check.ytd) {
      const skipped = combined < check.ytd;
      warnings.push({
        field: check.label,
        existingCents: check.existing,
        currentCents: check.current,
        combinedCents: combined,
        stubYtdCents: check.ytd,
        message: skipped
          ? `${check.label}: logged paychecks plus this stub equal $${formatCents(combined)}, but the stub YTD is $${formatCents(check.ytd)}. A paycheck may have been skipped.`
          : `${check.label}: logged paychecks plus this stub equal $${formatCents(combined)}, but the stub YTD is $${formatCents(check.ytd)}. Totals do not match.`,
      });
    }
  }
  return warnings;
}

module.exports = {
  parsePaystubText,
  ytdCrossCheck,
  normalizeDate,
};
