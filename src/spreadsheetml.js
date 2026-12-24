'use strict';

const { parseMoneyToCents, toSafeNumber } = require('./money');
const { normalizeDate } = require('./paystub-parser');

function decodeXml(value) {
  return String(value)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseSpreadsheetMl(xml) {
  if (!xml || !String(xml).includes('Workbook')) {
    throw new Error('file is not SpreadsheetML XML');
  }
  const worksheets = [];
  const sheetRe = /<Worksheet\b([^>]*)>([\s\S]*?)<\/Worksheet>/gi;
  let sheetMatch;
  while ((sheetMatch = sheetRe.exec(xml))) {
    const attrs = sheetMatch[1];
    const nameMatch = attrs.match(/ss:Name="([^"]+)"/i) || attrs.match(/Name="([^"]+)"/i);
    const name = nameMatch ? decodeXml(nameMatch[1]) : `Sheet${worksheets.length + 1}`;
    const rows = [];
    const rowRe = /<Row\b[^>]*>([\s\S]*?)<\/Row>/gi;
    let rowMatch;
    while ((rowMatch = rowRe.exec(sheetMatch[2]))) {
      const cells = [];
      const cellRe = /<Cell\b([^>]*)>([\s\S]*?)<\/Cell>|<Cell\b([^>]*)\/>/gi;
      let cellMatch;
      let cursor = 0;
      while ((cellMatch = cellRe.exec(rowMatch[1]))) {
        const cellAttrs = cellMatch[1] || cellMatch[3] || '';
        const indexMatch = cellAttrs.match(/ss:Index="(\d+)"/i);
        if (indexMatch) {
          const index = Number(indexMatch[1]) - 1;
          while (cursor < index) {
            cells.push('');
            cursor += 1;
          }
        }
        const inner = cellMatch[2] || '';
        const dataMatch = inner.match(/<Data\b[^>]*>([\s\S]*?)<\/Data>/i);
        cells.push(dataMatch ? decodeXml(dataMatch[1]).trim() : '');
        cursor += 1;
      }
      if (cells.some((c) => c !== '')) rows.push(cells);
    }
    worksheets.push({ name, rows });
  }
  return worksheets;
}

function headerIndex(header, aliases) {
  const lower = header.map((h) => String(h).trim().toLowerCase());
  for (const alias of aliases) {
    const idx = lower.indexOf(alias.toLowerCase());
    if (idx !== -1) return idx;
  }
  return -1;
}

function cell(row, idx) {
  if (idx < 0 || idx >= row.length) return '';
  return row[idx];
}

function moneyCell(row, idx) {
  const raw = cell(row, idx);
  if (!raw) return 0;
  return toSafeNumber(parseMoneyToCents(raw));
}

function importSpreadsheetRows(xml) {
  const sheets = parseSpreadsheetMl(xml);
  const paychecks = [];
  const deductions = [];

  for (const sheet of sheets) {
    if (sheet.rows.length === 0) continue;
    const header = sheet.rows[0];
    const name = sheet.name.toLowerCase();
    const looksLikePaychecks =
      name.includes('paycheck') ||
      headerIndex(header, ['fed taxable', 'fedtaxable', 'fed withheld', 'fedwithheld']) !== -1;
    const looksLikeDeductions =
      name.includes('deduction') || headerIndex(header, ['category']) !== -1;

    if (looksLikePaychecks && !name.includes('deduction')) {
      const dateIdx = headerIndex(header, ['date', 'advice date', 'advicedate']);
      const taxableIdx = headerIndex(header, ['fed taxable', 'fed taxable gross', 'taxable']);
      const withheldIdx = headerIndex(header, ['fed withheld', 'fed withholdng', 'withheld']);
      const grossIdx = headerIndex(header, ['gross', 'total gross']);
      const savedIdx = headerIndex(header, ['saved', 'set aside', 'set-aside']);
      const otIdx = headerIndex(header, ['overtime', 'ot']);
      const dtIdx = headerIndex(header, ['double time', 'doubletime']);
      const adviceIdx = headerIndex(header, ['advice #', 'advice', 'advice number']);
      for (const row of sheet.rows.slice(1)) {
        const date = normalizeDate(cell(row, dateIdx)) || cell(row, dateIdx);
        if (!date) continue;
        paychecks.push({
          adviceDate: date,
          adviceNumber: cell(row, adviceIdx) || null,
          fedTaxableCents: moneyCell(row, taxableIdx),
          fedWithheldCents: moneyCell(row, withheldIdx),
          grossCents: moneyCell(row, grossIdx),
          savedCents: moneyCell(row, savedIdx),
          overtimeCents: moneyCell(row, otIdx),
          doubleTimeCents: moneyCell(row, dtIdx),
        });
      }
    } else if (looksLikeDeductions) {
      const dateIdx = headerIndex(header, ['date']);
      const catIdx = headerIndex(header, ['category']);
      const amountIdx = headerIndex(header, ['amount']);
      const noteIdx = headerIndex(header, ['note', 'notes']);
      for (const row of sheet.rows.slice(1)) {
        const date = normalizeDate(cell(row, dateIdx)) || cell(row, dateIdx);
        const categoryRaw = cell(row, catIdx).toLowerCase().replace(/\s+/g, '_');
        if (!date || !categoryRaw) continue;
        let category = 'other';
        if (categoryRaw.includes('mortgage')) category = 'mortgage_interest';
        else if (categoryRaw.includes('property')) category = 'property_tax';
        else if (categoryRaw.includes('sales')) category = 'sales_tax';
        else if (categoryRaw.includes('charit') || categoryRaw.includes('tith')) category = 'charitable';
        deductions.push({
          date,
          category,
          amountCents: moneyCell(row, amountIdx),
          note: cell(row, noteIdx) || null,
        });
      }
    }
  }

  return { paychecks, deductions };
}

module.exports = {
  parseSpreadsheetMl,
  importSpreadsheetRows,
};
