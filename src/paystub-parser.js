'use strict';

const { parseMoneyToCents, toSafeNumber } = require('./money');

const MONEY_RE = /\(?-?\$?\d{1,3}(?:,\d{3})*(?:\.\d{2})\)?|\(?-?\$?\d+\.\d{2}\)?|\.\d{2}/g;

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
  for (const label of labels) {
    const re = new RegExp(`${label}\\s*[:#]?\\s*([^\\n]+)`, 'i');
    const match = text.match(re);
    if (match) return match[1].trim().split(/\s{2,}/)[0].trim();
  }
  return null;
}

function moneyTokens(line) {
  return line.match(MONEY_RE) || [];
}

function centsOrZero(token) {
  if (!token) return 0;
  return toSafeNumber(parseMoneyToCents(token));
}

function findLabeledAmounts(text, labels) {
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    for (const label of labels) {
      const idx = line.toLowerCase().indexOf(label.toLowerCase());
      if (idx === -1) continue;
      const after = line.slice(idx + label.length);
      const tokens = moneyTokens(after);
      if (tokens.length === 0) continue;
      const current = centsOrZero(tokens.length > 1 ? tokens[tokens.length - 2] : tokens[0]);
      const ytd = centsOrZero(tokens[tokens.length - 1]);
      return { current, ytd, line };
    }
  }
  return { current: 0, ytd: 0, line: null };
}

function parsePaystubText(text) {
  if (!text || !String(text).trim()) {
    throw new Error('pay stub text is empty');
  }
  const adviceDateRaw = extractHeaderValue(text, ['Advice Date']);
  const payBeginRaw = extractHeaderValue(text, ['Pay Begin Date', 'Pay Begin']);
  const payEndRaw = extractHeaderValue(text, ['Pay End Date', 'Pay End']);
  const adviceNumber = extractHeaderValue(text, ['Advice #', 'Advice Number', 'Advice No']);

  const totalGross = findLabeledAmounts(text, ['TOTAL GROSS']);
  const fedTaxable = findLabeledAmounts(text, ['FED TAXABLE GROSS']);
  const totalTaxes = findLabeledAmounts(text, ['TOTAL TAXES']);
  const totalDeductions = findLabeledAmounts(text, ['TOTAL DEDUCTIONS']);
  const netPay = findLabeledAmounts(text, ['NET PAY']);
  const fedWithholding = findLabeledAmounts(text, ['Fed Withholdng', 'Fed Withholding']);
  const fedSocialSec = findLabeledAmounts(text, ['Fed Social Sec']);
  const fedMedicare = findLabeledAmounts(text, ['Fed Medicare']);
  const fedAddlMed = findLabeledAmounts(text, ['Fed Addl Med']);
  const waFli = findLabeledAmounts(text, ['WA FLI/EE']);
  const waMli = findLabeledAmounts(text, ['WA MLI/EE']);
  const waIndustrial = findLabeledAmounts(text, ['WA WA INDUSTRIAL', 'WA INDUSTRIAL']);
  const overtime = findLabeledAmounts(text, ['Overtime']);
  const doubleTime = findLabeledAmounts(text, ['Double Time']);

  return {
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
      label: 'Fed Withholdng',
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
          ? `${check.label}: logged paychecks plus this stub equal ${combined} cents, but the stub YTD is ${check.ytd} cents. A paycheck may have been skipped.`
          : `${check.label}: logged paychecks plus this stub equal ${combined} cents, but the stub YTD is ${check.ytd} cents. Totals do not match.`,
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
