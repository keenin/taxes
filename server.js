'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { URL } = require('url');
const pkg = require('./package.json');
const dbApi = require('./src/db');
const { resolveTaxYearConfig, listConfiguredYears } = require('./src/tax-config');
const {
  computeYearPicture,
  serializePicture,
  previewPaycheckSetAside,
  qualifiedOvertimePremium,
  paycheckColumnTotals,
} = require('./src/tax-engine');
const { parsePaystubText, ytdCrossCheck } = require('./src/paystub-parser');
const { preparePaystubBatch } = require('./src/paystub-batch');
const { pdfToText } = require('./src/pdf');
const { importSpreadsheetRows } = require('./src/spreadsheetml');
const { parseMoneyToCents, parsePercentToRate, toSafeNumber } = require('./src/money');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY = 12 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function send(res, status, body, headers = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  res.writeHead(status, {
    'Content-Length': payload.length,
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(payload);
}

function sendJson(res, status, data) {
  send(res, status, JSON.stringify(data), { 'Content-Type': 'application/json; charset=utf-8' });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('request too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseJsonBody(buffer) {
  if (!buffer.length) return {};
  return JSON.parse(buffer.toString('utf8'));
}

function parseMultipart(buffer, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!match) throw new Error('missing multipart boundary');
  const boundary = match[1] || match[2];
  const parts = [];
  const sep = Buffer.from(`--${boundary}`);
  let start = buffer.indexOf(sep);
  while (start !== -1) {
    const next = buffer.indexOf(sep, start + sep.length);
    if (next === -1) break;
    let part = buffer.subarray(start + sep.length, next);
    if (part.subarray(0, 2).toString() === '\r\n') part = part.subarray(2);
    if (part.subarray(part.length - 2).toString() === '\r\n') part = part.subarray(0, part.length - 2);
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd !== -1) {
      const headerText = part.subarray(0, headerEnd).toString('utf8');
      const body = part.subarray(headerEnd + 4);
      const nameMatch = /name="([^"]+)"/i.exec(headerText);
      const fileMatch = /filename="([^"]*)"/i.exec(headerText);
      parts.push({
        name: nameMatch ? nameMatch[1] : null,
        filename: fileMatch ? fileMatch[1] : null,
        body,
      });
    }
    start = next;
  }
  return parts;
}

function readCents(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) throw new Error('money cents must be an integer');
    return value;
  }
  const s = String(value).trim();
  if (/^-?\d+$/.test(s)) return Number(s);
  return toSafeNumber(parseMoneyToCents(s));
}

function readRate(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) throw new Error('rate must be an integer scaled value');
    return value;
  }
  const s = String(value).trim();
  if (/^-?\d+$/.test(s) && Number(s) > 1000) return Number(s);
  return toSafeNumber(parsePercentToRate(s));
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function yearPicture(db, year, mode) {
  const bundle = dbApi.loadYearBundle(db, year);
  const { config, clonedFrom } = resolveTaxYearConfig(year);
  const picture = serializePicture(
    computeYearPicture({
      config,
      mode,
      paychecks: bundle.paychecks,
      deductions: bundle.deductions,
      otherItems: bundle.otherItems,
      quarterly: bundle.quarterly,
      yearSettings: bundle.yearSettings,
      asOfDate: todayIso(),
    })
  );
  return { ...bundle, config, clonedFrom, picture };
}

function paycheckFromBody(body) {
  return {
    adviceNumber: body.adviceNumber || null,
    adviceDate: body.adviceDate || body.date,
    payBegin: body.payBegin || null,
    payEnd: body.payEnd || null,
    grossCents: readCents(body.grossCents ?? body.gross, 0),
    fedTaxableCents: readCents(body.fedTaxableCents ?? body.fedTaxable, 0),
    fedWithheldCents: readCents(body.fedWithheldCents ?? body.fedWithheld, 0),
    fedSocialSecCents: readCents(body.fedSocialSecCents, 0),
    fedMedicareCents: readCents(body.fedMedicareCents, 0),
    fedAddlMedCents: readCents(body.fedAddlMedCents, 0),
    waFliEeCents: readCents(body.waFliEeCents, 0),
    waMliEeCents: readCents(body.waMliEeCents, 0),
    waIndustrialCents: readCents(body.waIndustrialCents, 0),
    overtimeCents: readCents(body.overtimeCents ?? body.overtime, 0),
    doubleTimeCents: readCents(body.doubleTimeCents ?? body.doubleTime, 0),
    otPremiumCents: readCents(body.otPremiumCents ?? body.otPremium, 0),
    totalTaxesCents: readCents(body.totalTaxesCents, 0),
    totalDeductionsCents: readCents(body.totalDeductionsCents, 0),
    netPayCents: readCents(body.netPayCents, 0),
    savedCents: readCents(body.savedCents ?? body.saved, 0),
    notes: body.notes || null,
  };
}

function displayOtPremiumCents(paycheck) {
  if ((paycheck.otPremiumCents || 0) > 0) return paycheck.otPremiumCents;
  return toSafeNumber(
    qualifiedOvertimePremium(paycheck.overtimeCents || 0, paycheck.doubleTimeCents || 0, null)
  );
}

function previewSetAside(db, year, paycheck, extraPaychecks = []) {
  const bundle = dbApi.loadYearBundle(db, year);
  const { config } = resolveTaxYearConfig(year);
  const priorPaychecks = [...bundle.paychecks, ...extraPaychecks];
  const without = computeYearPicture({
    config,
    mode: 'ytd',
    yearSettings: bundle.yearSettings,
    paychecks: priorPaychecks,
    deductions: bundle.deductions,
    otherItems: bundle.otherItems,
    quarterly: bundle.quarterly,
    asOfDate: todayIso(),
  });
  const hypothetical = {
    ...paycheck,
    id: -1,
    year,
    savedCents: 0,
  };
  const withPay = computeYearPicture({
    config,
    mode: 'ytd',
    yearSettings: bundle.yearSettings,
    paychecks: [...priorPaychecks, hypothetical],
    deductions: bundle.deductions,
    otherItems: bundle.otherItems,
    quarterly: bundle.quarterly,
    asOfDate: todayIso(),
  });
  const preview = previewPaycheckSetAside({
    pictureWithoutPaycheck: without,
    pictureWithPaycheck: withPay,
    paycheckTaxableCents: paycheck.fedTaxableCents,
    fedWithheldCents: paycheck.fedWithheldCents,
    estimatedRate: bundle.yearSettings.estimatedRate,
  });
  return {
    recommendedSetAsideCents: toSafeNumber(preview.recommendedSetAsideCents),
    estimatedRate: bundle.yearSettings.estimatedRate,
    actualEffectiveRate: toSafeNumber(preview.actualEffectiveRate),
    smoothingRate: toSafeNumber(preview.smoothingRate),
    picture: serializePicture(withPay),
  };
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  rel = decodeURIComponent(rel);
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    send(res, 403, 'Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      send(res, 404, 'Not found');
      return;
    }
    const ext = path.extname(filePath);
    send(res, 200, data, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  });
}

function createServer({ dataDir }) {
  const db = dbApi.openDatabase(dataDir);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const { pathname } = url;

      if (req.method === 'GET' && pathname === '/health') {
        sendJson(res, 200, { status: 'ok', version: pkg.version });
        return;
      }

      if (req.method === 'GET' && pathname === '/favicon.ico') {
        serveStatic(req, res, '/favicon.svg');
        return;
      }

      if (pathname.startsWith('/api/')) {
        await handleApi(db, req, res, url, dataDir);
        return;
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        serveStatic(req, res, pathname);
        return;
      }

      sendJson(res, 405, { error: 'method not allowed' });
    } catch (err) {
      const status = err.status || 500;
      sendJson(res, status, { error: err.message || 'server error' });
    }
  });

  server.db = db;
  server.dataDir = dataDir;
  return server;
}

async function handleApi(db, req, res, url, dataDir) {
  const { pathname } = url;
  const method = req.method;

  if (method === 'GET' && pathname === '/api/bootstrap') {
    const years = dbApi.listTaxYears(db);
    const selectedYear = Number(dbApi.getSetting(db, 'selected_year', String(years[0]?.year || 2026)));
    const mode = url.searchParams.get('mode') || dbApi.getSetting(db, 'view_mode', 'ytd');
    sendJson(res, 200, {
      version: pkg.version,
      selectedYear,
      textSize: dbApi.getSetting(db, 'text_size', 'large'),
      viewMode: mode,
      configuredYears: listConfiguredYears(),
      years,
      current: yearPicture(db, selectedYear, mode),
    });
    return;
  }

  if (method === 'GET' && pathname === '/api/years') {
    sendJson(res, 200, { years: dbApi.listTaxYears(db), configuredYears: listConfiguredYears() });
    return;
  }

  if (method === 'POST' && pathname === '/api/years') {
    const body = parseJsonBody(await readBody(req));
    const year = Number(body.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      sendJson(res, 400, { error: 'year must be a four-digit integer' });
      return;
    }
    const created = dbApi.createTaxYear(db, year);
    dbApi.setSetting(db, 'selected_year', String(year));
    sendJson(res, 201, created);
    return;
  }

  const yearMatch = pathname.match(/^\/api\/years\/(\d{4})(?:\/(.*))?$/);
  if (yearMatch) {
    const year = Number(yearMatch[1]);
    const rest = yearMatch[2] || '';
    if (!dbApi.getTaxYear(db, year)) dbApi.createTaxYear(db, year);

    if (method === 'GET' && rest === '') {
      const mode = url.searchParams.get('mode') || 'ytd';
      sendJson(res, 200, yearPicture(db, year, mode));
      return;
    }

    if (method === 'PUT' && rest === '') {
      const body = parseJsonBody(await readBody(req));
      const patch = {};
      if (body.estimatedRate !== undefined) patch.estimatedRate = readRate(body.estimatedRate);
      if (body.estimatedDeductionCents !== undefined || body.estimatedDeduction !== undefined) {
        patch.estimatedDeductionCents = readCents(body.estimatedDeductionCents ?? body.estimatedDeduction);
      }
      if (body.priorYearTaxCents !== undefined || body.priorYearTax !== undefined) {
        patch.priorYearTaxCents = readCents(body.priorYearTaxCents ?? body.priorYearTax);
      }
      if (body.priorYearAgiOver150k !== undefined) patch.priorYearAgiOver150k = Boolean(body.priorYearAgiOver150k);
      if (body.payPeriodsPerYear !== undefined) patch.payPeriodsPerYear = Number(body.payPeriodsPerYear);
      if (body.remainingTaxableOverrideCents !== undefined || body.remainingTaxableOverride !== undefined) {
        const raw = body.remainingTaxableOverrideCents ?? body.remainingTaxableOverride;
        patch.remainingTaxableOverrideCents = raw === null || raw === '' ? null : readCents(raw);
      }
      if (body.salesTaxTableCents !== undefined || body.salesTaxTable !== undefined) {
        patch.salesTaxTableCents = readCents(body.salesTaxTableCents ?? body.salesTaxTable);
      }
      if (body.useSalesTaxTable !== undefined) patch.useSalesTaxTable = Boolean(body.useSalesTaxTable);
      if (body.waPfmlRate !== undefined) patch.waPfmlRate = readRate(body.waPfmlRate);
      sendJson(res, 200, dbApi.updateTaxYear(db, year, patch));
      return;
    }

    if (method === 'POST' && rest === 'preview') {
      const body = parseJsonBody(await readBody(req));
      const paycheck = paycheckFromBody(body);
      sendJson(res, 200, previewSetAside(db, year, paycheck));
      return;
    }

    if (method === 'GET' && rest === 'paychecks') {
      const paychecks = dbApi.listPaychecks(db, year);
      const totals = paycheckColumnTotals(paychecks);
      sendJson(res, 200, {
        paychecks,
        totals: {
          fedTaxableCents: toSafeNumber(totals.fedTaxableCents),
          fedWithheldCents: toSafeNumber(totals.fedWithheldCents),
          grossCents: toSafeNumber(totals.grossCents),
          savedCents: toSafeNumber(totals.savedCents),
        },
      });
      return;
    }

    if (method === 'POST' && rest === 'paychecks') {
      const body = parseJsonBody(await readBody(req));
      const paycheck = paycheckFromBody(body);
      if (!paycheck.adviceDate) {
        sendJson(res, 400, { error: 'adviceDate is required' });
        return;
      }
      if (paycheck.savedCents === 0 && body.savedCents === undefined && body.saved === undefined) {
        const preview = previewSetAside(db, year, paycheck);
        paycheck.savedCents = preview.recommendedSetAsideCents;
      }
      const saved = dbApi.insertPaycheck(db, year, paycheck);
      sendJson(res, 201, saved);
      return;
    }

    if (method === 'POST' && rest === 'deductions') {
      const body = parseJsonBody(await readBody(req));
      if (!dbApi.isDeductionCategory(body.category)) {
        sendJson(res, 400, { error: 'category must be a supported deduction category' });
        return;
      }
      const saved = dbApi.insertDeduction(db, year, {
        date: body.date,
        category: body.category,
        amountCents: readCents(body.amountCents ?? body.amount),
        note: body.note || null,
      });
      sendJson(res, 201, saved);
      return;
    }

    if (method === 'POST' && rest === 'other-items') {
      const body = parseJsonBody(await readBody(req));
      const saved = dbApi.insertOtherItem(db, year, {
        date: body.date,
        type: body.type,
        amountCents: readCents(body.amountCents ?? body.amount),
        note: body.note || null,
        creditToSavingsBucket: Boolean(body.creditToSavingsBucket),
      });
      sendJson(res, 201, saved);
      return;
    }

    const quarterMatch = rest.match(/^quarterly\/(\d)$/);
    if (method === 'PUT' && quarterMatch) {
      const body = parseJsonBody(await readBody(req));
      const saved = dbApi.updateQuarterly(db, year, Number(quarterMatch[1]), {
        amountPaidCents:
          body.amountPaidCents !== undefined || body.amountPaid !== undefined
            ? readCents(body.amountPaidCents ?? body.amountPaid)
            : undefined,
        datePaid: body.datePaid,
      });
      sendJson(res, 200, saved);
      return;
    }

    if (method === 'POST' && rest === 'import/spreadsheetml') {
      const raw = await readBody(req);
      const xml = raw.toString('utf8');
      const imported = importSpreadsheetRows(xml);
      for (const p of imported.paychecks) dbApi.insertPaycheck(db, year, p);
      for (const d of imported.deductions) dbApi.insertDeduction(db, year, d);
      sendJson(res, 200, { imported });
      return;
    }
  }

  const paycheckMatch = pathname.match(/^\/api\/paychecks\/(\d+)$/);
  if (paycheckMatch) {
    const id = Number(paycheckMatch[1]);
    if (method === 'PUT') {
      const body = parseJsonBody(await readBody(req));
      sendJson(res, 200, dbApi.updatePaycheck(db, id, paycheckFromBody({ ...dbApi.getPaycheck(db, id), ...body })));
      return;
    }
    if (method === 'DELETE') {
      dbApi.deletePaycheck(db, id);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  const deductionMatch = pathname.match(/^\/api\/deductions\/(\d+)$/);
  if (deductionMatch) {
    const id = Number(deductionMatch[1]);
    if (method === 'PUT') {
      const body = parseJsonBody(await readBody(req));
      if (body.category !== undefined && !dbApi.isDeductionCategory(body.category)) {
        sendJson(res, 400, { error: 'category must be a supported deduction category' });
        return;
      }
      sendJson(
        res,
        200,
        dbApi.updateDeduction(db, id, {
          date: body.date,
          category: body.category,
          amountCents:
            body.amountCents !== undefined || body.amount !== undefined
              ? readCents(body.amountCents ?? body.amount)
              : undefined,
          note: body.note,
        })
      );
      return;
    }
    if (method === 'DELETE') {
      dbApi.deleteDeduction(db, id);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  const otherMatch = pathname.match(/^\/api\/other-items\/(\d+)$/);
  if (otherMatch) {
    const id = Number(otherMatch[1]);
    if (method === 'PUT') {
      const body = parseJsonBody(await readBody(req));
      sendJson(
        res,
        200,
        dbApi.updateOtherItem(db, id, {
          date: body.date,
          type: body.type,
          amountCents:
            body.amountCents !== undefined || body.amount !== undefined
              ? readCents(body.amountCents ?? body.amount)
              : undefined,
          note: body.note,
          creditToSavingsBucket: body.creditToSavingsBucket,
        })
      );
      return;
    }
    if (method === 'DELETE') {
      dbApi.deleteOtherItem(db, id);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  if (method === 'POST' && pathname === '/api/paystubs/parse') {
    const contentType = req.headers['content-type'] || '';
    const raw = await readBody(req);
    let pdfBuffer;
    const selectedYear = Number(dbApi.getSetting(db, 'selected_year', '2026'));
    let requestedYear = Number(url.searchParams.get('year') || selectedYear);
    try {
      if (contentType.includes('multipart/form-data')) {
        const parts = parseMultipart(raw, contentType);
        const file = parts.find((p) => p.filename || p.name === 'file' || p.name === 'pdf');
        const yearPart = parts.find((p) => p.name === 'year');
        if (yearPart) requestedYear = Number(yearPart.body.toString('utf8'));
        if (!file) {
          sendJson(res, 400, { error: 'PDF file is required' });
          return;
        }
        pdfBuffer = file.body;
      } else {
        pdfBuffer = raw;
      }
      if (!pdfBuffer || pdfBuffer.length < 5) {
        sendJson(res, 400, { error: 'PDF file is required' });
        return;
      }
      if (pdfBuffer.length > MAX_PDF_BYTES) {
        sendJson(res, 413, { error: 'PDF file is larger than 10 MB' });
        return;
      }
      if (!Number.isInteger(requestedYear) || requestedYear < 2000 || requestedYear > 2100) {
        requestedYear = selectedYear;
      }
      const text = await pdfToText(pdfBuffer, { dataDir });
      const parsed = parsePaystubText(text);
      const adviceYear = parsed.header.adviceDate
        ? Number(String(parsed.header.adviceDate).slice(0, 4))
        : requestedYear;
      const year =
        Number.isInteger(adviceYear) && adviceYear >= 2000 && adviceYear <= 2100
          ? adviceYear
          : requestedYear;
      if (!dbApi.getTaxYear(db, year)) dbApi.createTaxYear(db, year);
      const existing = dbApi.listPaychecks(db, year);
      const duplicate = parsed.header.adviceNumber
        ? dbApi.findPaycheckByAdvice(db, year, parsed.header.adviceNumber)
        : null;
      const warnings = ytdCrossCheck(existing, parsed);
      if (year !== requestedYear) {
        warnings.unshift({
          field: 'Advice Date',
          message: `This stub is dated ${parsed.header.adviceDate}, which belongs in tax year ${year}, not the selected year ${requestedYear}.`,
        });
      }
      if (duplicate) {
        warnings.unshift({
          field: 'Advice #',
          message: `Advice # ${parsed.header.adviceNumber} is already saved in ${year}.`,
        });
      }
      const paycheck = {
        year,
        adviceNumber: parsed.header.adviceNumber,
        adviceDate: parsed.header.adviceDate,
        payBegin: parsed.header.payBeginDate,
        payEnd: parsed.header.payEndDate,
        grossCents: parsed.current.totalGrossCents,
        fedTaxableCents: parsed.current.fedTaxableGrossCents,
        fedWithheldCents: parsed.current.fedWithholdingCents,
        fedSocialSecCents: parsed.current.fedSocialSecCents,
        fedMedicareCents: parsed.current.fedMedicareCents,
        fedAddlMedCents: parsed.current.fedAddlMedCents,
        waFliEeCents: parsed.current.waFliEeCents,
        waMliEeCents: parsed.current.waMliEeCents,
        waIndustrialCents: parsed.current.waIndustrialCents,
        overtimeCents: parsed.current.overtimeCents,
        doubleTimeCents: parsed.current.doubleTimeCents,
        otPremiumCents: 0,
        totalTaxesCents: parsed.current.totalTaxesCents,
        totalDeductionsCents: parsed.current.totalDeductionsCents,
        netPayCents: parsed.current.netPayCents,
      };
      const preview = previewSetAside(db, year, paycheck);
      sendJson(res, 200, {
        parsed,
        paycheck: { ...paycheck, displayOtPremiumCents: displayOtPremiumCents(paycheck) },
        year,
        duplicateAdvice: Boolean(duplicate),
        warnings,
        preview,
        textPreview: text.slice(0, 4000),
      });
    } catch (err) {
      sendJson(res, err.status || 400, { error: err.message || 'Could not parse this pay stub PDF.' });
    }
    return;
  }

  if (method === 'POST' && pathname === '/api/paystubs/batch-preview') {
    const body = parseJsonBody(await readBody(req));
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) {
      sendJson(res, 400, { error: 'At least one parsed pay stub is required' });
      return;
    }
    const years = new Set();
    for (const item of items) {
      const year = Number((item.paycheck && item.paycheck.year) || item.year || body.year);
      if (Number.isInteger(year)) years.add(year);
    }
    const existingByYear = {};
    for (const year of years) {
      if (!dbApi.getTaxYear(db, year)) dbApi.createTaxYear(db, year);
      existingByYear[year] = dbApi.listPaychecks(db, year);
    }
    const prepared = preparePaystubBatch(items, existingByYear);
    const priorByYear = {};
    const previewed = prepared.map((item) => {
      const paycheck = item.paycheck
        ? { ...item.paycheck, displayOtPremiumCents: displayOtPremiumCents(item.paycheck) }
        : null;
      if (!item.include || !paycheck) {
        return { ...item, paycheck, preview: null };
      }
      const year = Number(paycheck.year);
      if (!priorByYear[year]) priorByYear[year] = [];
      const preview = previewSetAside(db, year, paycheck, priorByYear[year]);
      const savedPaycheck = {
        ...paycheck,
        id: -1 * (priorByYear[year].length + 1),
        year,
        savedCents: preview.recommendedSetAsideCents,
      };
      priorByYear[year].push(savedPaycheck);
      return {
        ...item,
        paycheck: { ...paycheck, savedCents: preview.recommendedSetAsideCents },
        preview,
      };
    });
    sendJson(res, 200, {
      items: previewed,
      saveCount: previewed.filter((item) => item.include).length,
    });
    return;
  }

  if (method === 'GET' && pathname === '/api/export/json') {
    sendJson(res, 200, dbApi.exportAll(db));
    return;
  }

  if (method === 'POST' && pathname === '/api/import/json') {
    const body = parseJsonBody(await readBody(req));
    sendJson(res, 200, dbApi.importAll(db, body));
    return;
  }

  if (method === 'PUT' && pathname === '/api/settings') {
    const body = parseJsonBody(await readBody(req));
    if (body.selectedYear !== undefined) dbApi.setSetting(db, 'selected_year', body.selectedYear);
    if (body.textSize !== undefined) dbApi.setSetting(db, 'text_size', body.textSize);
    if (body.viewMode !== undefined) dbApi.setSetting(db, 'view_mode', body.viewMode);
    sendJson(res, 200, {
      selectedYear: dbApi.getSetting(db, 'selected_year', '2026'),
      textSize: dbApi.getSetting(db, 'text_size', 'large'),
      viewMode: dbApi.getSetting(db, 'view_mode', 'ytd'),
    });
    return;
  }

  sendJson(res, 404, { error: 'not found' });
}

function start() {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '::';
  const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
  const server = createServer({ dataDir });
  server.listen(port, host, () => {
    process.stdout.write(`taxes ${pkg.version} listening on [${host}]:${port}\n`);
  });
  return server;
}

if (require.main === module) start();

module.exports = { createServer, start };
