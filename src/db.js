'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { resolveTaxYearConfig, listConfiguredYears } = require('./tax-config');

const DEDUCTION_CATEGORIES = [
  'mortgage_interest',
  'property_tax',
  'sales_tax',
  'charitable',
  'other',
];

const MIGRATIONS = [
  {
    id: 1,
    name: '001_init',
    sql: `
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tax_years (
        year INTEGER PRIMARY KEY,
        estimated_rate INTEGER NOT NULL,
        estimated_deduction_cents INTEGER NOT NULL,
        prior_year_tax_cents INTEGER NOT NULL DEFAULT 0,
        prior_year_agi_over_150k INTEGER NOT NULL DEFAULT 0,
        pay_periods_per_year INTEGER NOT NULL DEFAULT 26,
        remaining_taxable_override_cents INTEGER,
        sales_tax_table_cents INTEGER NOT NULL,
        use_sales_tax_table INTEGER NOT NULL DEFAULT 1,
        wa_pfml_rate INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS paychecks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        year INTEGER NOT NULL,
        advice_number TEXT,
        advice_date TEXT NOT NULL,
        pay_begin TEXT,
        pay_end TEXT,
        gross_cents INTEGER NOT NULL DEFAULT 0,
        fed_taxable_cents INTEGER NOT NULL DEFAULT 0,
        fed_withheld_cents INTEGER NOT NULL DEFAULT 0,
        fed_social_sec_cents INTEGER NOT NULL DEFAULT 0,
        fed_medicare_cents INTEGER NOT NULL DEFAULT 0,
        fed_addl_med_cents INTEGER NOT NULL DEFAULT 0,
        wa_fli_ee_cents INTEGER NOT NULL DEFAULT 0,
        wa_mli_ee_cents INTEGER NOT NULL DEFAULT 0,
        wa_industrial_cents INTEGER NOT NULL DEFAULT 0,
        overtime_cents INTEGER NOT NULL DEFAULT 0,
        double_time_cents INTEGER NOT NULL DEFAULT 0,
        ot_premium_cents INTEGER NOT NULL DEFAULT 0,
        total_taxes_cents INTEGER NOT NULL DEFAULT 0,
        total_deductions_cents INTEGER NOT NULL DEFAULT 0,
        net_pay_cents INTEGER NOT NULL DEFAULT 0,
        saved_cents INTEGER NOT NULL DEFAULT 0,
        notes TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (year) REFERENCES tax_years(year)
      );

      CREATE TABLE IF NOT EXISTS deductions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        year INTEGER NOT NULL,
        entry_date TEXT NOT NULL,
        category TEXT NOT NULL,
        amount_cents INTEGER NOT NULL,
        note TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (year) REFERENCES tax_years(year)
      );

      CREATE TABLE IF NOT EXISTS other_tax_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        year INTEGER NOT NULL,
        entry_date TEXT NOT NULL,
        type TEXT NOT NULL,
        amount_cents INTEGER NOT NULL,
        note TEXT,
        credit_to_savings_bucket INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (year) REFERENCES tax_years(year)
      );

      CREATE TABLE IF NOT EXISTS quarterly_payments (
        year INTEGER NOT NULL,
        quarter INTEGER NOT NULL,
        due_date TEXT NOT NULL,
        amount_paid_cents INTEGER NOT NULL DEFAULT 0,
        date_paid TEXT,
        PRIMARY KEY (year, quarter),
        FOREIGN KEY (year) REFERENCES tax_years(year)
      );

      CREATE INDEX IF NOT EXISTS idx_paychecks_year_date ON paychecks(year, advice_date, id);
      CREATE INDEX IF NOT EXISTS idx_paychecks_advice ON paychecks(year, advice_number);
      CREATE INDEX IF NOT EXISTS idx_deductions_year ON deductions(year, entry_date, id);
      CREATE INDEX IF NOT EXISTS idx_other_items_year ON other_tax_items(year, entry_date, id);
    `,
  },
];

function nowIso() {
  return new Date().toISOString();
}

function openDatabase(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'taxes.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA journal_mode = WAL');
  migrate(db);
  seedDefaults(db);
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);
  const applied = new Set(
    db.prepare('SELECT id FROM schema_migrations').all().map((row) => row.id)
  );
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.id)) continue;
    db.exec('BEGIN');
    try {
      db.exec(migration.sql);
      db.prepare(
        'INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)'
      ).run(migration.id, migration.name, nowIso());
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

function priorYearItemizedTotal(db, year) {
  const prior = db.prepare('SELECT year FROM tax_years WHERE year = ?').get(year - 1);
  if (!prior) return 0;
  const rows = db.prepare('SELECT category, amount_cents FROM deductions WHERE year = ?').all(year - 1);
  const yearRow = db.prepare('SELECT * FROM tax_years WHERE year = ?').get(year - 1);
  let mortgage = 0;
  let propertyTax = 0;
  let salesLogged = 0;
  let charitable = 0;
  let other = 0;
  for (const row of rows) {
    if (row.category === 'mortgage_interest') mortgage += row.amount_cents;
    else if (row.category === 'property_tax') propertyTax += row.amount_cents;
    else if (row.category === 'sales_tax') salesLogged += row.amount_cents;
    else if (row.category === 'charitable') charitable += row.amount_cents;
    else other += row.amount_cents;
  }
  const sales = yearRow.use_sales_tax_table ? yearRow.sales_tax_table_cents : salesLogged;
  // Prefill uses logged itemized components; SALT cap and charitable floor applied later by the engine.
  return mortgage + propertyTax + sales + charitable + other;
}

function isDeductionCategory(category) {
  return DEDUCTION_CATEGORIES.includes(category);
}

function ensureQuarterlyRows(db, year) {
  const dates = [
    [1, `${year}-04-15`],
    [2, `${year}-06-15`],
    [3, `${year}-09-15`],
    [4, `${year + 1}-01-15`],
  ];
  const insert = db.prepare(`
    INSERT OR IGNORE INTO quarterly_payments (year, quarter, due_date, amount_paid_cents, date_paid)
    VALUES (?, ?, ?, 0, NULL)
  `);
  for (const [quarter, due] of dates) insert.run(year, quarter, due);
}

function createTaxYear(db, year) {
  const existing = db.prepare('SELECT year FROM tax_years WHERE year = ?').get(year);
  if (existing) {
    ensureQuarterlyRows(db, year);
    return getTaxYear(db, year);
  }
  const { config } = resolveTaxYearConfig(year);
  const estimatedDeduction = priorYearItemizedTotal(db, year);
  db.prepare(`
    INSERT INTO tax_years (
      year, estimated_rate, estimated_deduction_cents, prior_year_tax_cents,
      prior_year_agi_over_150k, pay_periods_per_year, remaining_taxable_override_cents,
      sales_tax_table_cents, use_sales_tax_table, wa_pfml_rate, created_at
    ) VALUES (?, ?, ?, 0, 0, 26, NULL, ?, 1, ?, ?)
  `).run(
    year,
    18000,
    estimatedDeduction,
    config.salesTaxTableCents,
    config.waPfmlEmployeeRate,
    nowIso()
  );
  ensureQuarterlyRows(db, year);
  return getTaxYear(db, year);
}

function seedDefaults(db) {
  const selected = db.prepare('SELECT value FROM app_settings WHERE key = ?').get('selected_year');
  if (!selected) {
    db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('selected_year', '2026');
  }
  const textSize = db.prepare('SELECT value FROM app_settings WHERE key = ?').get('text_size');
  if (!textSize) {
    db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('text_size', 'large');
  }
  const mode = db.prepare('SELECT value FROM app_settings WHERE key = ?').get('view_mode');
  if (!mode) {
    db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?)').run('view_mode', 'ytd');
  }
  for (const year of listConfiguredYears()) createTaxYear(db, year);
}

function getSetting(db, key, fallback) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(db, key, value) {
  db.prepare(`
    INSERT INTO app_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, String(value));
}

function mapYear(row) {
  if (!row) return null;
  return {
    year: row.year,
    estimatedRate: row.estimated_rate,
    estimatedDeductionCents: row.estimated_deduction_cents,
    priorYearTaxCents: row.prior_year_tax_cents,
    priorYearAgiOver150k: Boolean(row.prior_year_agi_over_150k),
    payPeriodsPerYear: row.pay_periods_per_year,
    remainingTaxableOverrideCents: row.remaining_taxable_override_cents,
    salesTaxTableCents: row.sales_tax_table_cents,
    useSalesTaxTable: Boolean(row.use_sales_tax_table),
    waPfmlRate: row.wa_pfml_rate,
  };
}

function getTaxYear(db, year) {
  return mapYear(db.prepare('SELECT * FROM tax_years WHERE year = ?').get(year));
}

function listTaxYears(db) {
  return db.prepare('SELECT * FROM tax_years ORDER BY year').all().map(mapYear);
}

function updateTaxYear(db, year, patch) {
  const current = db.prepare('SELECT * FROM tax_years WHERE year = ?').get(year);
  if (!current) throw new Error('tax year not found');
  const next = {
    estimated_rate: patch.estimatedRate ?? current.estimated_rate,
    estimated_deduction_cents: patch.estimatedDeductionCents ?? current.estimated_deduction_cents,
    prior_year_tax_cents: patch.priorYearTaxCents ?? current.prior_year_tax_cents,
    prior_year_agi_over_150k:
      patch.priorYearAgiOver150k === undefined
        ? current.prior_year_agi_over_150k
        : patch.priorYearAgiOver150k
          ? 1
          : 0,
    pay_periods_per_year: patch.payPeriodsPerYear ?? current.pay_periods_per_year,
    remaining_taxable_override_cents:
      patch.remainingTaxableOverrideCents === undefined
        ? current.remaining_taxable_override_cents
        : patch.remainingTaxableOverrideCents,
    sales_tax_table_cents: patch.salesTaxTableCents ?? current.sales_tax_table_cents,
    use_sales_tax_table:
      patch.useSalesTaxTable === undefined
        ? current.use_sales_tax_table
        : patch.useSalesTaxTable
          ? 1
          : 0,
    wa_pfml_rate: patch.waPfmlRate ?? current.wa_pfml_rate,
  };
  db.prepare(`
    UPDATE tax_years SET
      estimated_rate = ?,
      estimated_deduction_cents = ?,
      prior_year_tax_cents = ?,
      prior_year_agi_over_150k = ?,
      pay_periods_per_year = ?,
      remaining_taxable_override_cents = ?,
      sales_tax_table_cents = ?,
      use_sales_tax_table = ?,
      wa_pfml_rate = ?
    WHERE year = ?
  `).run(
    next.estimated_rate,
    next.estimated_deduction_cents,
    next.prior_year_tax_cents,
    next.prior_year_agi_over_150k,
    next.pay_periods_per_year,
    next.remaining_taxable_override_cents,
    next.sales_tax_table_cents,
    next.use_sales_tax_table,
    next.wa_pfml_rate,
    year
  );
  return getTaxYear(db, year);
}

function mapPaycheck(row) {
  return {
    id: row.id,
    year: row.year,
    adviceNumber: row.advice_number,
    adviceDate: row.advice_date,
    payBegin: row.pay_begin,
    payEnd: row.pay_end,
    grossCents: row.gross_cents,
    fedTaxableCents: row.fed_taxable_cents,
    fedWithheldCents: row.fed_withheld_cents,
    fedSocialSecCents: row.fed_social_sec_cents,
    fedMedicareCents: row.fed_medicare_cents,
    fedAddlMedCents: row.fed_addl_med_cents,
    waFliEeCents: row.wa_fli_ee_cents,
    waMliEeCents: row.wa_mli_ee_cents,
    waIndustrialCents: row.wa_industrial_cents,
    overtimeCents: row.overtime_cents,
    doubleTimeCents: row.double_time_cents,
    otPremiumCents: row.ot_premium_cents,
    totalTaxesCents: row.total_taxes_cents,
    totalDeductionsCents: row.total_deductions_cents,
    netPayCents: row.net_pay_cents,
    savedCents: row.saved_cents,
    notes: row.notes,
  };
}

function listPaychecks(db, year) {
  return db
    .prepare('SELECT * FROM paychecks WHERE year = ? ORDER BY advice_date, id')
    .all(year)
    .map(mapPaycheck);
}

function getPaycheck(db, id) {
  const row = db.prepare('SELECT * FROM paychecks WHERE id = ?').get(id);
  return row ? mapPaycheck(row) : null;
}

function findPaycheckByAdvice(db, year, adviceNumber) {
  if (!adviceNumber) return null;
  const row = db
    .prepare('SELECT * FROM paychecks WHERE year = ? AND advice_number = ?')
    .get(year, String(adviceNumber));
  return row ? mapPaycheck(row) : null;
}

function insertPaycheck(db, year, data) {
  const result = db.prepare(`
    INSERT INTO paychecks (
      year, advice_number, advice_date, pay_begin, pay_end,
      gross_cents, fed_taxable_cents, fed_withheld_cents, fed_social_sec_cents,
      fed_medicare_cents, fed_addl_med_cents, wa_fli_ee_cents, wa_mli_ee_cents,
      wa_industrial_cents, overtime_cents, double_time_cents, ot_premium_cents,
      total_taxes_cents, total_deductions_cents, net_pay_cents, saved_cents, notes, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    year,
    data.adviceNumber || null,
    data.adviceDate,
    data.payBegin || null,
    data.payEnd || null,
    data.grossCents || 0,
    data.fedTaxableCents || 0,
    data.fedWithheldCents || 0,
    data.fedSocialSecCents || 0,
    data.fedMedicareCents || 0,
    data.fedAddlMedCents || 0,
    data.waFliEeCents || 0,
    data.waMliEeCents || 0,
    data.waIndustrialCents || 0,
    data.overtimeCents || 0,
    data.doubleTimeCents || 0,
    data.otPremiumCents || 0,
    data.totalTaxesCents || 0,
    data.totalDeductionsCents || 0,
    data.netPayCents || 0,
    data.savedCents || 0,
    data.notes || null,
    nowIso()
  );
  return getPaycheck(db, Number(result.lastInsertRowid));
}

function updatePaycheck(db, id, data) {
  const current = getPaycheck(db, id);
  if (!current) throw new Error('paycheck not found');
  const next = { ...current, ...data };
  db.prepare(`
    UPDATE paychecks SET
      advice_number = ?, advice_date = ?, pay_begin = ?, pay_end = ?,
      gross_cents = ?, fed_taxable_cents = ?, fed_withheld_cents = ?,
      fed_social_sec_cents = ?, fed_medicare_cents = ?, fed_addl_med_cents = ?,
      wa_fli_ee_cents = ?, wa_mli_ee_cents = ?, wa_industrial_cents = ?,
      overtime_cents = ?, double_time_cents = ?, ot_premium_cents = ?,
      total_taxes_cents = ?, total_deductions_cents = ?, net_pay_cents = ?,
      saved_cents = ?, notes = ?
    WHERE id = ?
  `).run(
    next.adviceNumber || null,
    next.adviceDate,
    next.payBegin || null,
    next.payEnd || null,
    next.grossCents || 0,
    next.fedTaxableCents || 0,
    next.fedWithheldCents || 0,
    next.fedSocialSecCents || 0,
    next.fedMedicareCents || 0,
    next.fedAddlMedCents || 0,
    next.waFliEeCents || 0,
    next.waMliEeCents || 0,
    next.waIndustrialCents || 0,
    next.overtimeCents || 0,
    next.doubleTimeCents || 0,
    next.otPremiumCents || 0,
    next.totalTaxesCents || 0,
    next.totalDeductionsCents || 0,
    next.netPayCents || 0,
    next.savedCents || 0,
    next.notes || null,
    id
  );
  return getPaycheck(db, id);
}

function deletePaycheck(db, id) {
  db.prepare('DELETE FROM paychecks WHERE id = ?').run(id);
}

function mapDeduction(row) {
  return {
    id: row.id,
    year: row.year,
    date: row.entry_date,
    category: row.category,
    amountCents: row.amount_cents,
    note: row.note,
  };
}

function listDeductions(db, year) {
  return db
    .prepare('SELECT * FROM deductions WHERE year = ? ORDER BY entry_date, id')
    .all(year)
    .map(mapDeduction);
}

function insertDeduction(db, year, data) {
  const result = db.prepare(`
    INSERT INTO deductions (year, entry_date, category, amount_cents, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(year, data.date, data.category, data.amountCents, data.note || null, nowIso());
  return mapDeduction(db.prepare('SELECT * FROM deductions WHERE id = ?').get(Number(result.lastInsertRowid)));
}

function updateDeduction(db, id, data) {
  const row = db.prepare('SELECT * FROM deductions WHERE id = ?').get(id);
  if (!row) throw new Error('deduction not found');
  db.prepare(`
    UPDATE deductions SET entry_date = ?, category = ?, amount_cents = ?, note = ? WHERE id = ?
  `).run(
    data.date ?? row.entry_date,
    data.category ?? row.category,
    data.amountCents ?? row.amount_cents,
    data.note === undefined ? row.note : data.note,
    id
  );
  return mapDeduction(db.prepare('SELECT * FROM deductions WHERE id = ?').get(id));
}

function deleteDeduction(db, id) {
  db.prepare('DELETE FROM deductions WHERE id = ?').run(id);
}

function mapOther(row) {
  return {
    id: row.id,
    year: row.year,
    date: row.entry_date,
    type: row.type,
    amountCents: row.amount_cents,
    note: row.note,
    creditToSavingsBucket: Boolean(row.credit_to_savings_bucket),
  };
}

function listOtherItems(db, year) {
  return db
    .prepare('SELECT * FROM other_tax_items WHERE year = ? ORDER BY entry_date, id')
    .all(year)
    .map(mapOther);
}

function insertOtherItem(db, year, data) {
  const result = db.prepare(`
    INSERT INTO other_tax_items (
      year, entry_date, type, amount_cents, note, credit_to_savings_bucket, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    year,
    data.date,
    data.type,
    data.amountCents,
    data.note || null,
    data.creditToSavingsBucket ? 1 : 0,
    nowIso()
  );
  return mapOther(
    db.prepare('SELECT * FROM other_tax_items WHERE id = ?').get(Number(result.lastInsertRowid))
  );
}

function updateOtherItem(db, id, data) {
  const row = db.prepare('SELECT * FROM other_tax_items WHERE id = ?').get(id);
  if (!row) throw new Error('other tax item not found');
  db.prepare(`
    UPDATE other_tax_items
    SET entry_date = ?, type = ?, amount_cents = ?, note = ?, credit_to_savings_bucket = ?
    WHERE id = ?
  `).run(
    data.date ?? row.entry_date,
    data.type ?? row.type,
    data.amountCents ?? row.amount_cents,
    data.note === undefined ? row.note : data.note,
    data.creditToSavingsBucket === undefined
      ? row.credit_to_savings_bucket
      : data.creditToSavingsBucket
        ? 1
        : 0,
    id
  );
  return mapOther(db.prepare('SELECT * FROM other_tax_items WHERE id = ?').get(id));
}

function deleteOtherItem(db, id) {
  db.prepare('DELETE FROM other_tax_items WHERE id = ?').run(id);
}

function listQuarterly(db, year) {
  ensureQuarterlyRows(db, year);
  return db
    .prepare('SELECT * FROM quarterly_payments WHERE year = ? ORDER BY quarter')
    .all(year)
    .map((row) => ({
      year: row.year,
      quarter: row.quarter,
      dueDate: row.due_date,
      amountPaidCents: row.amount_paid_cents,
      datePaid: row.date_paid,
    }));
}

function updateQuarterly(db, year, quarter, data) {
  ensureQuarterlyRows(db, year);
  const row = db
    .prepare('SELECT * FROM quarterly_payments WHERE year = ? AND quarter = ?')
    .get(year, quarter);
  if (!row) throw new Error('quarter not found');
  db.prepare(`
    UPDATE quarterly_payments SET amount_paid_cents = ?, date_paid = ?
    WHERE year = ? AND quarter = ?
  `).run(
    data.amountPaidCents ?? row.amount_paid_cents,
    data.datePaid === undefined ? row.date_paid : data.datePaid,
    year,
    quarter
  );
  return listQuarterly(db, year).find((q) => q.quarter === quarter);
}

function loadYearBundle(db, year) {
  const yearSettings = getTaxYear(db, year);
  if (!yearSettings) throw new Error('tax year not found');
  return {
    yearSettings,
    paychecks: listPaychecks(db, year),
    deductions: listDeductions(db, year),
    otherItems: listOtherItems(db, year),
    quarterly: listQuarterly(db, year),
  };
}

function exportAll(db) {
  const years = listTaxYears(db);
  return {
    exportedAt: nowIso(),
    settings: {
      selectedYear: getSetting(db, 'selected_year', '2026'),
      textSize: getSetting(db, 'text_size', 'large'),
      viewMode: getSetting(db, 'view_mode', 'ytd'),
    },
    years: years.map((yearSettings) => ({
      ...yearSettings,
      paychecks: listPaychecks(db, yearSettings.year),
      deductions: listDeductions(db, yearSettings.year),
      otherItems: listOtherItems(db, yearSettings.year),
      quarterly: listQuarterly(db, yearSettings.year),
    })),
  };
}

function importAll(db, payload) {
  if (!payload || !Array.isArray(payload.years)) {
    throw new Error('backup JSON must include a years array');
  }
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM paychecks');
    db.exec('DELETE FROM deductions');
    db.exec('DELETE FROM other_tax_items');
    db.exec('DELETE FROM quarterly_payments');
    db.exec('DELETE FROM tax_years');
    if (payload.settings) {
      if (payload.settings.selectedYear) setSetting(db, 'selected_year', payload.settings.selectedYear);
      if (payload.settings.textSize) setSetting(db, 'text_size', payload.settings.textSize);
      if (payload.settings.viewMode) setSetting(db, 'view_mode', payload.settings.viewMode);
    }
    for (const yearData of payload.years) {
      createTaxYear(db, yearData.year);
      updateTaxYear(db, yearData.year, yearData);
      for (const p of yearData.paychecks || []) insertPaycheck(db, yearData.year, p);
      for (const d of yearData.deductions || []) insertDeduction(db, yearData.year, d);
      for (const item of yearData.otherItems || []) insertOtherItem(db, yearData.year, item);
      for (const q of yearData.quarterly || []) {
        updateQuarterly(db, yearData.year, q.quarter, q);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return exportAll(db);
}

module.exports = {
  DEDUCTION_CATEGORIES,
  isDeductionCategory,
  openDatabase,
  migrate,
  createTaxYear,
  getTaxYear,
  listTaxYears,
  updateTaxYear,
  getSetting,
  setSetting,
  listPaychecks,
  getPaycheck,
  findPaycheckByAdvice,
  insertPaycheck,
  updatePaycheck,
  deletePaycheck,
  listDeductions,
  insertDeduction,
  updateDeduction,
  deleteDeduction,
  listOtherItems,
  insertOtherItem,
  updateOtherItem,
  deleteOtherItem,
  listQuarterly,
  updateQuarterly,
  loadYearBundle,
  exportAll,
  importAll,
  priorYearItemizedTotal,
};
