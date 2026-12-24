'use strict';

const fs = require('fs');
const path = require('path');

const CONFIG_DIR = path.join(__dirname, '..', 'config', 'tax-years');

const INTEGER_FIELDS = [
  'year',
  'standardDeductionCents',
  'saltCapCents',
  'saltPhaseDownRate',
  'saltPhaseDownMagiCents',
  'saltFloorCents',
  'additionalMedicareRate',
  'additionalMedicareThresholdCents',
  'socialSecurityRate',
  'socialSecurityWageBaseCents',
  'socialSecurityMaxCents',
  'overtimeDeductionCapCents',
  'overtimePhaseDownPerThousandCents',
  'overtimePhaseDownStartCents',
  'overtimePhaseDownEndCents',
  'waCaresRate',
  'waPfmlEmployeeRate',
  'salesTaxTableCents',
  'charitableAgiFloorRate',
  'charitableAgiCapRate',
  'safeHarborCurrentYearRate',
  'safeHarborPriorYearRate',
  'safeHarborPriorYearHighAgiRate',
  'safeHarborHighAgiThresholdCents',
];

function assertConfigIntegers(config, filePath) {
  for (const field of INTEGER_FIELDS) {
    if (!Number.isInteger(config[field])) {
      throw new Error(`${filePath}: ${field} must be an integer`);
    }
  }
  if (!Array.isArray(config.brackets) || config.brackets.length === 0) {
    throw new Error(`${filePath}: brackets must be a non-empty array`);
  }
  for (const [i, bracket] of config.brackets.entries()) {
    if (bracket.upToCents !== null && !Number.isInteger(bracket.upToCents)) {
      throw new Error(`${filePath}: brackets[${i}].upToCents must be an integer or null`);
    }
    if (!Number.isInteger(bracket.rate)) {
      throw new Error(`${filePath}: brackets[${i}].rate must be an integer`);
    }
  }
}

function loadTaxYearConfig(year) {
  const filePath = path.join(CONFIG_DIR, `${year}.json`);
  if (!fs.existsSync(filePath)) return null;
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  assertConfigIntegers(raw, filePath);
  return raw;
}

function listConfiguredYears() {
  if (!fs.existsSync(CONFIG_DIR)) return [];
  return fs
    .readdirSync(CONFIG_DIR)
    .filter((name) => /^\d{4}\.json$/.test(name))
    .map((name) => Number(name.slice(0, 4)))
    .sort((a, b) => a - b);
}

function loadAllTaxYearConfigs() {
  const out = {};
  for (const year of listConfiguredYears()) {
    out[year] = loadTaxYearConfig(year);
  }
  return out;
}

function resolveTaxYearConfig(year) {
  const exact = loadTaxYearConfig(year);
  if (exact) return { config: exact, clonedFrom: null };
  const years = listConfiguredYears();
  if (years.length === 0) {
    throw new Error('no tax-year JSON configs found in config/tax-years');
  }
  const fallbackYear = years[years.length - 1];
  const cloned = { ...loadTaxYearConfig(fallbackYear), year };
  return { config: cloned, clonedFrom: fallbackYear };
}

module.exports = {
  CONFIG_DIR,
  loadTaxYearConfig,
  listConfiguredYears,
  loadAllTaxYearConfigs,
  resolveTaxYearConfig,
};
