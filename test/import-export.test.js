'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openDatabase, insertPaycheck, insertDeduction, exportAll, importAll, listPaychecks, listDeductions } = require('../src/db');
const { importSpreadsheetRows } = require('../src/spreadsheetml');

describe('JSON export/import and SpreadsheetML import', () => {
  let dir;
  let db;

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taxes-test-'));
    db = openDatabase(dir);
  });

  after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('round-trips a JSON backup with synthetic rows', () => {
    insertPaycheck(db, 2026, {
      adviceDate: '2026-01-16',
      adviceNumber: '100001',
      grossCents: 450000,
      fedTaxableCents: 440000,
      fedWithheldCents: 62000,
      savedCents: 17200,
    });
    insertDeduction(db, 2026, {
      date: '2026-02-01',
      category: 'mortgage_interest',
      amountCents: 80000,
      note: 'synthetic interest',
    });
    const backup = exportAll(db);
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'taxes-test-'));
    const db2 = openDatabase(dir2);
    importAll(db2, backup);
    const paychecks = listPaychecks(db2, 2026);
    const deductions = listDeductions(db2, 2026);
    assert.equal(paychecks.length, 1);
    assert.equal(paychecks[0].fedTaxableCents, 440000);
    assert.equal(deductions[0].amountCents, 80000);
    fs.rmSync(dir2, { recursive: true, force: true });
  });

  it('imports SpreadsheetML paycheck and deduction rows', () => {
    const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="Paychecks">
  <Table>
   <Row>
    <Cell><Data ss:Type="String">Date</Data></Cell>
    <Cell><Data ss:Type="String">Fed Taxable</Data></Cell>
    <Cell><Data ss:Type="String">Fed Withheld</Data></Cell>
    <Cell><Data ss:Type="String">Gross</Data></Cell>
    <Cell><Data ss:Type="String">Saved</Data></Cell>
   </Row>
   <Row>
    <Cell><Data ss:Type="String">01/30/2026</Data></Cell>
    <Cell><Data ss:Type="String">4,400.00</Data></Cell>
    <Cell><Data ss:Type="String">620.00</Data></Cell>
    <Cell><Data ss:Type="String">4,500.00</Data></Cell>
    <Cell><Data ss:Type="String">172.00</Data></Cell>
   </Row>
  </Table>
 </Worksheet>
 <Worksheet ss:Name="Deductions">
  <Table>
   <Row>
    <Cell><Data ss:Type="String">Date</Data></Cell>
    <Cell><Data ss:Type="String">Category</Data></Cell>
    <Cell><Data ss:Type="String">Amount</Data></Cell>
    <Cell><Data ss:Type="String">Note</Data></Cell>
   </Row>
   <Row>
    <Cell><Data ss:Type="String">02/01/2026</Data></Cell>
    <Cell><Data ss:Type="String">Property tax</Data></Cell>
    <Cell><Data ss:Type="String">1,200.00</Data></Cell>
    <Cell><Data ss:Type="String">synthetic parcel</Data></Cell>
   </Row>
  </Table>
 </Worksheet>
</Workbook>`;
    const imported = importSpreadsheetRows(xml);
    assert.equal(imported.paychecks.length, 1);
    assert.equal(imported.paychecks[0].fedTaxableCents, 440000);
    assert.equal(imported.paychecks[0].adviceDate, '2026-01-30');
    assert.equal(imported.deductions.length, 1);
    assert.equal(imported.deductions[0].category, 'property_tax');
    assert.equal(imported.deductions[0].amountCents, 120000);
  });

  it('imports SpreadsheetML charitable and tithing deduction rows', () => {
    const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="Deductions">
  <Table>
   <Row>
    <Cell><Data ss:Type="String">Date</Data></Cell>
    <Cell><Data ss:Type="String">Category</Data></Cell>
    <Cell><Data ss:Type="String">Amount</Data></Cell>
    <Cell><Data ss:Type="String">Note</Data></Cell>
   </Row>
   <Row>
    <Cell><Data ss:Type="String">03/01/2026</Data></Cell>
    <Cell><Data ss:Type="String">Charitable / Tithing</Data></Cell>
    <Cell><Data ss:Type="String">1,500.00</Data></Cell>
    <Cell><Data ss:Type="String">synthetic gift</Data></Cell>
   </Row>
  </Table>
 </Worksheet>
</Workbook>`;
    const imported = importSpreadsheetRows(xml);
    assert.equal(imported.deductions.length, 1);
    assert.equal(imported.deductions[0].category, 'charitable');
    assert.equal(imported.deductions[0].amountCents, 150000);
  });
});
