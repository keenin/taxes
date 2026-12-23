'use strict';

const { ytdCrossCheck } = require('./paystub-parser');

function adviceKey(value) {
  return value ? String(value) : '';
}

function compareBatchItems(a, b) {
  const dateA = (a.paycheck && a.paycheck.adviceDate) || '';
  const dateB = (b.paycheck && b.paycheck.adviceDate) || '';
  if (dateA !== dateB) return dateA < dateB ? -1 : 1;
  const numA = adviceKey(a.paycheck && a.paycheck.adviceNumber);
  const numB = adviceKey(b.paycheck && b.paycheck.adviceNumber);
  if (numA !== numB) {
    if (/^\d+$/.test(numA) && /^\d+$/.test(numB)) {
      if (numA.length !== numB.length) return numA.length - numB.length;
    }
    return numA < numB ? -1 : 1;
  }
  return String(a.filename || '').localeCompare(String(b.filename || ''));
}

function paycheckAsLogged(paycheck) {
  return {
    grossCents: paycheck.grossCents || 0,
    fedTaxableCents: paycheck.fedTaxableCents || 0,
    fedWithheldCents: paycheck.fedWithheldCents || 0,
  };
}

function preparePaystubBatch(items, existingByYear) {
  const existingMap = existingByYear || {};
  const sorted = (items || []).slice().sort(compareBatchItems);
  const seenByYear = {};
  const sequenceByYear = {};

  for (const [year, rows] of Object.entries(existingMap)) {
    seenByYear[year] = new Set((rows || []).map((row) => adviceKey(row.adviceNumber)).filter(Boolean));
    sequenceByYear[year] = (rows || []).map(paycheckAsLogged);
  }

  return sorted.map((item, index) => {
    const year = String((item.paycheck && item.paycheck.year) || item.year || '');
    if (!seenByYear[year]) seenByYear[year] = new Set();
    if (!sequenceByYear[year]) sequenceByYear[year] = [];

    const parseError = item.error || null;
    const adviceNumber = adviceKey(item.paycheck && item.paycheck.adviceNumber);
    const duplicateSaved = Boolean(adviceNumber && seenByYear[year].has(adviceNumber) &&
      (existingMap[year] || []).some((row) => adviceKey(row.adviceNumber) === adviceNumber));
    const duplicateBatch = Boolean(
      adviceNumber &&
        sorted.slice(0, index).some(
          (prior) =>
            String((prior.paycheck && prior.paycheck.year) || prior.year || '') === year &&
            adviceKey(prior.paycheck && prior.paycheck.adviceNumber) === adviceNumber
        )
    );
    const duplicate = duplicateSaved || duplicateBatch;
    const includeDefault = !parseError && !duplicate;
    const include = item.include === undefined ? includeDefault : Boolean(item.include) && includeDefault;

    const warnings = [];
    if (parseError) {
      warnings.push({ field: 'Parse', message: parseError });
    }
    if (duplicateSaved) {
      warnings.push({
        field: 'Advice #',
        message: `Advice # ${adviceNumber} is already saved in ${year}.`,
      });
    } else if (duplicateBatch) {
      warnings.push({
        field: 'Advice #',
        message: `Advice # ${adviceNumber} is duplicated in this upload batch.`,
      });
    }

    if (!parseError && item.parsed && include) {
      warnings.push(...ytdCrossCheck(sequenceByYear[year], item.parsed));
      sequenceByYear[year].push(paycheckAsLogged(item.paycheck));
      if (adviceNumber) seenByYear[year].add(adviceNumber);
    } else if (!parseError && adviceNumber && !duplicate) {
      seenByYear[year].add(adviceNumber);
    }

    let status = 'Ready';
    if (parseError) status = 'Error';
    else if (duplicateSaved) status = 'Already saved';
    else if (duplicateBatch) status = 'Duplicate in batch';
    else if (!include) status = 'Skipped';
    else if (warnings.length) status = 'Warning';

    return {
      ...item,
      year: year ? Number(year) : item.year,
      include,
      duplicateAdvice: duplicate,
      duplicateSaved,
      duplicateBatch,
      warnings,
      status,
    };
  });
}

module.exports = {
  compareBatchItems,
  preparePaystubBatch,
};
