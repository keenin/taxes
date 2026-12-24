'use strict';

const {
  RATE_SCALE,
  toBigInt,
  toSafeNumber,
  roundHalfUpDiv,
  applyRate,
  maxBig,
  minBig,
  clampNonNegative,
} = require('./money');

function incomeTaxBracketSlices(taxableCents, brackets) {
  let remaining = clampNonNegative(taxableCents);
  let prevCap = 0n;
  let tax = 0n;
  const slices = [];
  for (const bracket of brackets) {
    const cap = bracket.upToCents === null ? null : toBigInt(bracket.upToCents);
    const width = cap === null ? remaining : cap - prevCap;
    const slice = remaining > 0n ? (cap === null ? remaining : minBig(remaining, width)) : 0n;
    const sliceTax = slice > 0n ? applyRate(slice, bracket.rate) : 0n;
    slices.push({
      fromCents: prevCap,
      upToCents: cap,
      taxedCents: slice,
      rate: toBigInt(bracket.rate),
      taxCents: sliceTax,
    });
    tax += sliceTax;
    remaining -= slice;
    if (cap !== null) prevCap = cap;
  }
  return { slices, taxCents: tax };
}

function incomeTaxOnTaxable(taxableCents, brackets) {
  return incomeTaxBracketSlices(taxableCents, brackets).taxCents;
}

function marginalBracket(taxableCents, brackets) {
  const taxable = clampNonNegative(taxableCents);
  if (taxable === 0n) {
    return { rate: brackets[0].rate, upToCents: brackets[0].upToCents };
  }
  for (const bracket of brackets) {
    if (bracket.upToCents === null || taxable <= toBigInt(bracket.upToCents)) {
      return { rate: bracket.rate, upToCents: bracket.upToCents };
    }
  }
  const last = brackets[brackets.length - 1];
  return { rate: last.rate, upToCents: last.upToCents };
}

function effectiveSaltCap(magiCents, config) {
  const magi = toBigInt(magiCents);
  const cap = toBigInt(config.saltCapCents);
  const floor = toBigInt(config.saltFloorCents);
  const threshold = toBigInt(config.saltPhaseDownMagiCents);
  if (magi <= threshold) return cap;
  const excess = magi - threshold;
  const reduction = applyRate(excess, config.saltPhaseDownRate);
  return maxBig(floor, cap - reduction);
}

function qualifiedOvertimePremium(overtimeCents, doubleTimeCents, manualPremiumCents) {
  if (manualPremiumCents !== null && manualPremiumCents !== undefined) {
    return clampNonNegative(manualPremiumCents);
  }
  const ot = clampNonNegative(overtimeCents || 0);
  const dt = clampNonNegative(doubleTimeCents || 0);
  return roundHalfUpDiv(ot, 3n) + roundHalfUpDiv(dt, 4n);
}

function qualifiedOvertimeDeduction(premiumCents, magiCents, config) {
  const premium = clampNonNegative(premiumCents);
  const cap = toBigInt(config.overtimeDeductionCapCents);
  const start = toBigInt(config.overtimePhaseDownStartCents);
  const magi = toBigInt(magiCents);
  const cappedPremium = minBig(premium, cap);
  let reduction = 0n;
  let allowed = cappedPremium;
  if (magi > start) {
    const excess = magi - start;
    const thousands = excess / 100000n; // $1,000 = 100000 cents; statute: each full $1,000
    reduction = thousands * toBigInt(config.overtimePhaseDownPerThousandCents);
    allowed = clampNonNegative(cappedPremium - reduction);
  }
  return {
    premiumCents: premium,
    capCents: cap,
    cappedPremiumCents: cappedPremium,
    phaseDownStartCents: start,
    phaseoutReductionCents: reduction,
    deductionCents: allowed,
    magiCents: magi,
  };
}

function additionalMedicareTax(medicareWagesCents, config) {
  const wages = clampNonNegative(medicareWagesCents);
  const threshold = toBigInt(config.additionalMedicareThresholdCents);
  const excess = wages > threshold ? wages - threshold : 0n;
  return applyRate(excess, config.additionalMedicareRate);
}

function socialSecurityTax(ssWagesCents, config) {
  const wages = clampNonNegative(ssWagesCents);
  const base = toBigInt(config.socialSecurityWageBaseCents);
  const taxable = minBig(wages, base);
  const tax = applyRate(taxable, config.socialSecurityRate);
  return minBig(tax, toBigInt(config.socialSecurityMaxCents));
}

function waCaresTax(grossCents, config) {
  return applyRate(clampNonNegative(grossCents), config.waCaresRate);
}

function waPfmlTax(grossCents, config, pfmlRate) {
  const wages = clampNonNegative(grossCents);
  const base = toBigInt(config.socialSecurityWageBaseCents);
  const taxable = minBig(wages, base);
  const rate = pfmlRate === undefined || pfmlRate === null ? config.waPfmlEmployeeRate : pfmlRate;
  return applyRate(taxable, rate);
}

function charitableDeduction({ charitablePaidCents, agiCents, config }) {
  const paid = clampNonNegative(charitablePaidCents || 0);
  const agi = clampNonNegative(agiCents || 0);
  const floorRate = toBigInt(config.charitableAgiFloorRate || 0);
  const capRate = toBigInt(config.charitableAgiCapRate || 0);
  const floor = applyRate(agi, floorRate);
  const cap = applyRate(agi, capRate);
  const afterFloor = clampNonNegative(paid - floor);
  const allowed = minBig(afterFloor, cap);
  return {
    charitablePaidCents: paid,
    charitableFloorCents: floor,
    charitableCapCents: cap,
    charitableAllowedCents: allowed,
    charitableAgiFloorRate: floorRate,
    charitableAgiCapRate: capRate,
    charitableCapApplied: afterFloor > cap,
  };
}

function itemizedDeduction({
  mortgageInterestCents,
  propertyTaxCents,
  salesTaxCents,
  otherDeductionsCents,
  charitableAllowedCents,
  magiCents,
  config,
}) {
  const saltCap = effectiveSaltCap(magiCents, config);
  const saltPaid = clampNonNegative(propertyTaxCents) + clampNonNegative(salesTaxCents);
  const saltAllowed = minBig(saltCap, saltPaid);
  const total =
    clampNonNegative(mortgageInterestCents) +
    saltAllowed +
    clampNonNegative(otherDeductionsCents) +
    clampNonNegative(charitableAllowedCents || 0);
  return {
    saltCapCents: saltCap,
    saltPaidCents: saltPaid,
    saltAllowedCents: saltAllowed,
    itemizedCents: total,
  };
}

function effectiveDeduction({ itemizedCents, estimatedDeductionCents, standardDeductionCents }) {
  const itemized = clampNonNegative(itemizedCents);
  const estimated = clampNonNegative(estimatedDeductionCents);
  const standard = clampNonNegative(standardDeductionCents);
  const effective = maxBig(itemized, maxBig(estimated, standard));
  let source = 'standard';
  if (effective === itemized && itemized >= estimated && itemized >= standard) source = 'itemized';
  else if (effective === estimated && estimated >= standard) source = 'estimated';
  return {
    itemizedCents: itemized,
    estimatedDeductionCents: estimated,
    standardDeductionCents: standard,
    effectiveDeductionCents: effective,
    source,
  };
}

function recommendedSetAside({
  paycheckTaxableCents,
  estimatedRate,
  actualEffectiveRate,
  fedWithheldCents,
}) {
  const taxable = toBigInt(paycheckTaxableCents);
  if (taxable <= 0n) return 0n;
  const estimated = toBigInt(estimatedRate);
  const actual = toBigInt(actualEffectiveRate);
  const rate = maxBig(estimated, actual);
  const target = applyRate(taxable, rate);
  const withheld = toBigInt(fedWithheldCents);
  return maxBig(0n, target - withheld);
}

function actualEffectiveRate(liabilityCents, incomeBaseCents) {
  const base = toBigInt(incomeBaseCents);
  if (base <= 0n) return 0n;
  return roundHalfUpDiv(toBigInt(liabilityCents) * RATE_SCALE, base);
}

function priorYearSafeHarbor(priorYearTaxCents, priorYearAgiOver150k, config) {
  const prior = toBigInt(priorYearTaxCents || 0);
  if (prior <= 0n) return null;
  const rate = priorYearAgiOver150k
    ? config.safeHarborPriorYearHighAgiRate
    : config.safeHarborPriorYearRate;
  return applyRate(prior, rate);
}

function annualSafeHarborTarget({
  projectedTotalFederalTaxCents,
  priorYearTaxCents,
  priorYearAgiOver150k,
  config,
}) {
  const ninety = applyRate(projectedTotalFederalTaxCents, config.safeHarborCurrentYearRate);
  const prior = priorYearSafeHarbor(priorYearTaxCents, priorYearAgiOver150k, config);
  if (prior === null) return ninety;
  return minBig(ninety, prior);
}

function quarterlyDueDates(year) {
  return [
    { quarter: 1, dueDate: `${year}-04-15`, label: `Apr 15, ${year}`, cumulativeRate: 25000 },
    { quarter: 2, dueDate: `${year}-06-15`, label: `Jun 15, ${year}`, cumulativeRate: 50000 },
    { quarter: 3, dueDate: `${year}-09-15`, label: `Sep 15, ${year}`, cumulativeRate: 75000 },
    { quarter: 4, dueDate: `${year + 1}-01-15`, label: `Jan 15, ${year + 1}`, cumulativeRate: 100000 },
  ];
}

function quarterlyMinimums({
  year,
  safeHarborTargetCents,
  withholdingByDueDate,
  paymentsByQuarter,
}) {
  const target = toBigInt(safeHarborTargetCents);
  const rows = [];
  let priorPayments = 0n;
  for (const q of quarterlyDueDates(year)) {
    const cumulative = applyRate(target, q.cumulativeRate);
    const withheld = toBigInt(withholdingByDueDate[q.quarter] || 0);
    const paidThis = toBigInt(paymentsByQuarter[q.quarter] || 0);
    const minimumDue = maxBig(0n, cumulative - withheld - priorPayments - paidThis);
    rows.push({
      quarter: q.quarter,
      dueDate: q.dueDate,
      label: q.label,
      cumulativeTargetCents: cumulative,
      ytdWithholdingCents: withheld,
      priorQuarterlyPaymentsCents: priorPayments,
      amountPaidCents: paidThis,
      minimumDueCents: minimumDue,
    });
    priorPayments += paidThis;
  }
  return rows;
}

function savingsBucket({ paycheckSavedCents, quarterlyPaidCents, creditedInterestCents }) {
  return (
    toBigInt(paycheckSavedCents) - toBigInt(quarterlyPaidCents) + toBigInt(creditedInterestCents)
  );
}

function taxesStillOwed({ totalFederalLiabilityCents, totalFedWithheldCents, totalQuarterlyPaidCents }) {
  return (
    toBigInt(totalFederalLiabilityCents) -
    toBigInt(totalFedWithheldCents) -
    toBigInt(totalQuarterlyPaidCents)
  );
}

function sumField(rows, field) {
  let total = 0n;
  for (const row of rows) total += toBigInt(row[field] || 0);
  return total;
}

function paycheckColumnTotals(paychecks) {
  const rows = paychecks || [];
  return {
    fedTaxableCents: sumField(rows, 'fedTaxableCents'),
    fedWithheldCents: sumField(rows, 'fedWithheldCents'),
    grossCents: sumField(rows, 'grossCents'),
    savedCents: sumField(rows, 'savedCents'),
  };
}

function projectRemaining({
  paychecks,
  payPeriodsPerYear,
  remainingTaxableOverrideCents,
}) {
  const logged = paychecks.length;
  const periods = Math.max(0, Number(payPeriodsPerYear) || 0);
  const remainingCount = Math.max(0, periods - logged);
  const ytdTaxable = sumField(paychecks, 'fedTaxableCents');
  const ytdGross = sumField(paychecks, 'grossCents');
  const ytdWithheld = sumField(paychecks, 'fedWithheldCents');
  const ytdAddl = sumField(paychecks, 'fedAddlMedCents');
  const ytdOt = sumField(paychecks, 'overtimeCents');
  const ytdDt = sumField(paychecks, 'doubleTimeCents');
  const ytdPremium = sumField(paychecks, 'otPremiumCents');
  const ytdSs = sumField(paychecks, 'fedSocialSecCents');
  const ytdMed = sumField(paychecks, 'fedMedicareCents');
  const ytdFli = sumField(paychecks, 'waFliEeCents');
  const ytdMli = sumField(paychecks, 'waMliEeCents');
  const ytdLi = sumField(paychecks, 'waIndustrialCents');
  const ytdSaved = sumField(paychecks, 'savedCents');

  const empty = {
    remainingCount,
    remainingTaxableCents: 0n,
    remainingGrossCents: 0n,
    remainingWithheldCents: 0n,
    remainingAddlMedCents: 0n,
    remainingOvertimeCents: 0n,
    remainingDoubleTimeCents: 0n,
    remainingOtPremiumCents: 0n,
    remainingSocialSecCents: 0n,
    remainingMedicareCents: 0n,
    remainingWaFliCents: 0n,
    remainingWaMliCents: 0n,
    remainingWaIndustrialCents: 0n,
    remainingSavedCents: 0n,
  };

  if (remainingTaxableOverrideCents !== null && remainingTaxableOverrideCents !== undefined) {
    const remainingTaxable = clampNonNegative(remainingTaxableOverrideCents);
    if (ytdTaxable <= 0n) {
      return { ...empty, remainingTaxableCents: remainingTaxable };
    }
    const scale = (amount) => roundHalfUpDiv(amount * remainingTaxable, ytdTaxable);
    return {
      remainingCount,
      remainingTaxableCents: remainingTaxable,
      remainingGrossCents: scale(ytdGross),
      remainingWithheldCents: scale(ytdWithheld),
      remainingAddlMedCents: scale(ytdAddl),
      remainingOvertimeCents: scale(ytdOt),
      remainingDoubleTimeCents: scale(ytdDt),
      remainingOtPremiumCents: scale(ytdPremium),
      remainingSocialSecCents: scale(ytdSs),
      remainingMedicareCents: scale(ytdMed),
      remainingWaFliCents: scale(ytdFli),
      remainingWaMliCents: scale(ytdMli),
      remainingWaIndustrialCents: scale(ytdLi),
      remainingSavedCents: scale(ytdSaved),
    };
  }

  if (logged === 0 || remainingCount === 0) return empty;
  const avg = (amount) => roundHalfUpDiv(amount, BigInt(logged));
  const times = (amount) => avg(amount) * BigInt(remainingCount);
  return {
    remainingCount,
    remainingTaxableCents: times(ytdTaxable),
    remainingGrossCents: times(ytdGross),
    remainingWithheldCents: times(ytdWithheld),
    remainingAddlMedCents: times(ytdAddl),
    remainingOvertimeCents: times(ytdOt),
    remainingDoubleTimeCents: times(ytdDt),
    remainingOtPremiumCents: times(ytdPremium),
    remainingSocialSecCents: times(ytdSs),
    remainingMedicareCents: times(ytdMed),
    remainingWaFliCents: times(ytdFli),
    remainingWaMliCents: times(ytdMli),
    remainingWaIndustrialCents: times(ytdLi),
    remainingSavedCents: times(ytdSaved),
  };
}

function withholdingAsOf(paychecks, dueDate, extraWithheldCents) {
  let total = 0n;
  for (const p of paychecks) {
    if (!p.adviceDate || p.adviceDate <= dueDate) {
      total += toBigInt(p.fedWithheldCents || 0) + toBigInt(p.fedAddlMedCents || 0);
    }
  }
  if (extraWithheldCents) total += toBigInt(extraWithheldCents);
  return total;
}

function computeYearPicture(input) {
  const config = input.config;
  const mode = input.mode === 'projected' ? 'projected' : 'ytd';
  const paychecks = input.paychecks || [];
  const deductions = input.deductions || [];
  const otherItems = input.otherItems || [];
  const quarterly = input.quarterly || [];
  const yearSettings = input.yearSettings;

  const projection =
    mode === 'projected'
      ? projectRemaining({
          paychecks,
          payPeriodsPerYear: yearSettings.payPeriodsPerYear,
          remainingTaxableOverrideCents: yearSettings.remainingTaxableOverrideCents,
        })
      : projectRemaining({
          paychecks,
          payPeriodsPerYear: paychecks.length,
          remainingTaxableOverrideCents: null,
        });

  const wagesTaxable = sumField(paychecks, 'fedTaxableCents') + projection.remainingTaxableCents;
  const medicareWages = sumField(paychecks, 'grossCents') + projection.remainingGrossCents;
  let premium = 0n;
  for (const paycheck of paychecks) {
    if (toBigInt(paycheck.otPremiumCents || 0) > 0n) {
      premium += toBigInt(paycheck.otPremiumCents);
    } else {
      premium += qualifiedOvertimePremium(
        paycheck.overtimeCents || 0,
        paycheck.doubleTimeCents || 0,
        null
      );
    }
  }
  if (projection.remainingOtPremiumCents > 0n) {
    premium += projection.remainingOtPremiumCents;
  } else {
    premium += qualifiedOvertimePremium(
      projection.remainingOvertimeCents,
      projection.remainingDoubleTimeCents,
      null
    );
  }

  let interest = 0n;
  let otherIncome = 0n;
  let adjustments = 0n;
  let credits = 0n;
  let creditedInterest = 0n;
  for (const item of otherItems) {
    const amount = toBigInt(item.amountCents || 0);
    if (item.type === 'interest') {
      interest += amount;
      if (item.creditToSavingsBucket) creditedInterest += amount;
    } else if (item.type === 'other_income') otherIncome += amount;
    else if (item.type === 'adjustment') adjustments += amount;
    else if (item.type === 'credit') credits += amount;
  }

  const totalIncome = wagesTaxable + interest + otherIncome;
  const paycheckTotals = paycheckColumnTotals(paychecks);
  const agi = clampNonNegative(totalIncome - adjustments);
  const magi = agi;

  let mortgage = 0n;
  let propertyTax = 0n;
  let salesTaxLogged = 0n;
  let charitablePaid = 0n;
  let otherDed = 0n;
  for (const d of deductions) {
    const amount = toBigInt(d.amountCents || 0);
    if (d.category === 'mortgage_interest') mortgage += amount;
    else if (d.category === 'property_tax') propertyTax += amount;
    else if (d.category === 'sales_tax') salesTaxLogged += amount;
    else if (d.category === 'charitable') charitablePaid += amount;
    else otherDed += amount;
  }
  const salesTaxTable = toBigInt(
    yearSettings.salesTaxTableCents ?? config.salesTaxTableCents
  );
  const salesTaxUsed = yearSettings.useSalesTaxTable ? salesTaxTable : salesTaxLogged;
  const charitable = charitableDeduction({
    charitablePaidCents: charitablePaid,
    agiCents: agi,
    config,
  });

  const itemized = itemizedDeduction({
    mortgageInterestCents: mortgage,
    propertyTaxCents: propertyTax,
    salesTaxCents: salesTaxUsed,
    otherDeductionsCents: otherDed,
    charitableAllowedCents: charitable.charitableAllowedCents,
    magiCents: magi,
    config,
  });
  const deduction = effectiveDeduction({
    itemizedCents: itemized.itemizedCents,
    estimatedDeductionCents: yearSettings.estimatedDeductionCents || 0,
    standardDeductionCents: config.standardDeductionCents,
  });
  const ot = qualifiedOvertimeDeduction(premium, magi, config);
  const taxableIncome = clampNonNegative(
    agi - deduction.effectiveDeductionCents - ot.deductionCents
  );
  const bracketTax = incomeTaxBracketSlices(taxableIncome, config.brackets);
  const incomeTaxBeforeCredits = bracketTax.taxCents;
  const incomeTax = clampNonNegative(incomeTaxBeforeCredits - credits);
  const addlMedThreshold = toBigInt(config.additionalMedicareThresholdCents);
  const addlMedWagesOverThreshold =
    medicareWages > addlMedThreshold ? medicareWages - addlMedThreshold : 0n;
  const addlMed = additionalMedicareTax(medicareWages, config);
  const totalFederalLiability = incomeTax + addlMed;

  const fedWithheld =
    sumField(paychecks, 'fedWithheldCents') + projection.remainingWithheldCents;
  const addlMedWithheld =
    sumField(paychecks, 'fedAddlMedCents') + projection.remainingAddlMedCents;
  const totalFedPaidWithholding = fedWithheld + addlMedWithheld;
  const quarterlyPaid = quarterly.reduce((acc, q) => acc + toBigInt(q.amountPaidCents || 0), 0n);
  const paycheckSaved = sumField(paychecks, 'savedCents');
  const bucket = savingsBucket({
    paycheckSavedCents: paycheckSaved,
    quarterlyPaidCents: quarterlyPaid,
    creditedInterestCents: creditedInterest,
  });
  const owed = taxesStillOwed({
    totalFederalLiabilityCents: totalFederalLiability,
    totalFedWithheldCents: totalFedPaidWithholding,
    totalQuarterlyPaidCents: quarterlyPaid,
  });
  const totalPaid = totalFedPaidWithholding + quarterlyPaid;
  const remainingOwed = owed > 0n ? owed : 0n;
  const overpaid = owed < 0n ? -owed : 0n;

  const incomeBase = wagesTaxable + interest + otherIncome;
  const effectiveRate = actualEffectiveRate(incomeTax, incomeBase);
  const estimatedRate = toBigInt(yearSettings.estimatedRate);
  const bracket = marginalBracket(taxableIncome, config.brackets);

  const paymentsByQuarter = { 1: 0n, 2: 0n, 3: 0n, 4: 0n };
  for (const q of quarterly) {
    paymentsByQuarter[q.quarter] = toBigInt(q.amountPaidCents || 0);
  }
  const extraProjectedWithholding =
    mode === 'projected' ? projection.remainingWithheldCents + projection.remainingAddlMedCents : 0n;
  const asOfDate = input.asOfDate || '';
  const withholdingByDueDate = {};
  for (const q of quarterlyDueDates(yearSettings.year)) {
    const asOf = withholdingAsOf(paychecks, q.dueDate, 0n);
    withholdingByDueDate[q.quarter] =
      mode === 'projected' && q.dueDate >= asOfDate ? asOf + extraProjectedWithholding : asOf;
  }

  const currentYearSafeHarbor = applyRate(
    totalFederalLiability,
    config.safeHarborCurrentYearRate
  );
  const priorYearSafeHarborCents = priorYearSafeHarbor(
    yearSettings.priorYearTaxCents || 0,
    Boolean(yearSettings.priorYearAgiOver150k),
    config
  );
  const priorYearSafeHarborRate = yearSettings.priorYearAgiOver150k
    ? config.safeHarborPriorYearHighAgiRate
    : config.safeHarborPriorYearRate;
  const safeHarborTarget = annualSafeHarborTarget({
    projectedTotalFederalTaxCents: totalFederalLiability,
    priorYearTaxCents: yearSettings.priorYearTaxCents || 0,
    priorYearAgiOver150k: Boolean(yearSettings.priorYearAgiOver150k),
    config,
  });
  const quarters = quarterlyMinimums({
    year: yearSettings.year,
    safeHarborTargetCents: safeHarborTarget,
    withholdingByDueDate,
    paymentsByQuarter,
  });

  const ssWages = medicareWages;
  const ssTaxExpected = socialSecurityTax(ssWages, config);
  const pfmlRate = yearSettings.waPfmlRate ?? config.waPfmlEmployeeRate;
  const pfmlExpected = waPfmlTax(ssWages, config, pfmlRate);
  const caresExpected = waCaresTax(medicareWages, config);

  return {
    mode,
    wagesTaxableCents: wagesTaxable,
    medicareWagesCents: medicareWages,
    interestCents: interest,
    otherIncomeCents: otherIncome,
    grossTaxableIncomeCents: totalIncome,
    paycheckTotals,
    adjustmentsCents: adjustments,
    creditsCents: credits,
    creditedInterestCents: creditedInterest,
    agiCents: agi,
    magiCents: magi,
    mortgageInterestCents: mortgage,
    propertyTaxCents: propertyTax,
    salesTaxLoggedCents: salesTaxLogged,
    salesTaxTableCents: salesTaxTable,
    salesTaxUsedCents: salesTaxUsed,
    useSalesTaxTable: Boolean(yearSettings.useSalesTaxTable),
    saltCapCents: itemized.saltCapCents,
    saltPaidCents: itemized.saltPaidCents,
    saltAllowedCents: itemized.saltAllowedCents,
    charitablePaidCents: charitable.charitablePaidCents,
    charitableFloorCents: charitable.charitableFloorCents,
    charitableCapCents: charitable.charitableCapCents,
    charitableAllowedCents: charitable.charitableAllowedCents,
    charitableAgiFloorRate: charitable.charitableAgiFloorRate,
    charitableAgiCapRate: charitable.charitableAgiCapRate,
    charitableCapApplied: charitable.charitableCapApplied,
    itemizedCents: deduction.itemizedCents,
    estimatedDeductionCents: deduction.estimatedDeductionCents,
    standardDeductionCents: deduction.standardDeductionCents,
    effectiveDeductionCents: deduction.effectiveDeductionCents,
    deductionSource: deduction.source,
    overtimePremiumCents: ot.premiumCents,
    overtimeDeductionCents: ot.deductionCents,
    overtimeCapCents: ot.capCents,
    taxableIncomeCents: taxableIncome,
    incomeTaxBeforeCreditsCents: incomeTaxBeforeCredits,
    incomeTaxCents: incomeTax,
    additionalMedicareTaxCents: addlMed,
    additionalMedicareWithheldCents: addlMedWithheld,
    totalFederalLiabilityCents: totalFederalLiability,
    fedWithheldCents: fedWithheld,
    totalFedPaidWithholdingCents: totalFedPaidWithholding,
    quarterlyPaidCents: quarterlyPaid,
    paycheckSavedCents: paycheckSaved,
    savingsBucketCents: bucket,
    taxesStillOwedCents: owed,
    bucketAheadCents: bucket - owed,
    estimatedRate,
    actualEffectiveRate: effectiveRate,
    smoothingRate: maxBig(estimatedRate, effectiveRate),
    marginalRate: bracket.rate,
    marginalBracketUpToCents: bracket.upToCents,
    safeHarborTargetCents: safeHarborTarget,
    quarters,
    projection,
    socialSecurityWageBaseCents: toBigInt(config.socialSecurityWageBaseCents),
    socialSecurityExpectedCents: ssTaxExpected,
    socialSecurityWithheldCents:
      sumField(paychecks, 'fedSocialSecCents') + projection.remainingSocialSecCents,
    waPfmlRate: toBigInt(pfmlRate),
    waPfmlExpectedCents: pfmlExpected,
    waFliWithheldCents: sumField(paychecks, 'waFliEeCents') + projection.remainingWaFliCents,
    waMliWithheldCents: sumField(paychecks, 'waMliEeCents') + projection.remainingWaMliCents,
    waCaresExpectedCents: caresExpected,
    waIndustrialWithheldCents:
      sumField(paychecks, 'waIndustrialCents') + projection.remainingWaIndustrialCents,
    paycheckCount: paychecks.length,
    form1040: {
      wagesTaxableCents: wagesTaxable,
      interestCents: interest,
      otherIncomeCents: otherIncome,
      totalIncomeCents: totalIncome,
      adjustmentsCents: adjustments,
      agiCents: agi,
      mortgageInterestCents: mortgage,
      propertyTaxCents: propertyTax,
      salesTaxUsedCents: salesTaxUsed,
      saltPaidCents: itemized.saltPaidCents,
      saltCapCents: itemized.saltCapCents,
      saltAllowedCents: itemized.saltAllowedCents,
      charitablePaidCents: charitable.charitablePaidCents,
      charitableFloorCents: charitable.charitableFloorCents,
      charitableCapCents: charitable.charitableCapCents,
      charitableAllowedCents: charitable.charitableAllowedCents,
      charitableAgiFloorRate: charitable.charitableAgiFloorRate,
      charitableAgiCapRate: charitable.charitableAgiCapRate,
      charitableCapApplied: charitable.charitableCapApplied,
      otherItemizedCents: otherDed,
      itemizedCents: deduction.itemizedCents,
      estimatedDeductionCents: deduction.estimatedDeductionCents,
      standardDeductionCents: deduction.standardDeductionCents,
      deductionUsedCents: deduction.effectiveDeductionCents,
      deductionSource: deduction.source,
      overtimePremiumCents: ot.premiumCents,
      overtimeCapCents: ot.capCents,
      overtimeCappedPremiumCents: ot.cappedPremiumCents,
      overtimeMagiCents: ot.magiCents,
      overtimePhaseDownStartCents: ot.phaseDownStartCents,
      overtimePhaseoutReductionCents: ot.phaseoutReductionCents,
      overtimeDeductionCents: ot.deductionCents,
      taxableIncomeCents: taxableIncome,
      bracketSlices: bracketTax.slices,
      bracketTaxTotalCents: bracketTax.taxCents,
      incomeTaxBeforeCreditsCents: incomeTaxBeforeCredits,
      creditsCents: credits,
      incomeTaxCents: incomeTax,
      medicareWagesCents: medicareWages,
      additionalMedicareThresholdCents: addlMedThreshold,
      additionalMedicareWagesOverThresholdCents: addlMedWagesOverThreshold,
      additionalMedicareRate: toBigInt(config.additionalMedicareRate),
      additionalMedicareTaxCents: addlMed,
      totalFederalLiabilityCents: totalFederalLiability,
      fedWithheldCents: fedWithheld,
      additionalMedicareWithheldCents: addlMedWithheld,
      quarterlyPaidCents: quarterlyPaid,
      totalPaidCents: totalPaid,
      taxesStillOwedCents: owed,
      remainingOwedCents: remainingOwed,
      overpaidCents: overpaid,
      currentYearSafeHarborRate: toBigInt(config.safeHarborCurrentYearRate),
      currentYearSafeHarborCents: currentYearSafeHarbor,
      priorYearTaxCents: toBigInt(yearSettings.priorYearTaxCents || 0),
      priorYearSafeHarborRate: toBigInt(priorYearSafeHarborRate),
      priorYearSafeHarborCents,
      safeHarborTargetCents: safeHarborTarget,
    },
  };
}

function serializeValue(value) {
  if (typeof value === 'bigint') return toSafeNumber(value);
  if (Array.isArray(value)) return value.map(serializeValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = serializeValue(v);
    return out;
  }
  return value;
}

function serializePicture(picture) {
  return serializeValue(picture);
}

function previewPaycheckSetAside({
  pictureWithoutPaycheck,
  pictureWithPaycheck,
  paycheckTaxableCents,
  fedWithheldCents,
  estimatedRate,
}) {
  const actual = pictureWithPaycheck.actualEffectiveRate;
  const recommended = recommendedSetAside({
    paycheckTaxableCents,
    estimatedRate,
    actualEffectiveRate: actual,
    fedWithheldCents,
  });
  return {
    recommendedSetAsideCents: recommended,
    estimatedRate: toBigInt(estimatedRate),
    actualEffectiveRate: actual,
    smoothingRate: maxBig(toBigInt(estimatedRate), toBigInt(actual)),
    picture: pictureWithPaycheck,
    priorPicture: pictureWithoutPaycheck,
  };
}

module.exports = {
  incomeTaxBracketSlices,
  incomeTaxOnTaxable,
  marginalBracket,
  effectiveSaltCap,
  qualifiedOvertimePremium,
  qualifiedOvertimeDeduction,
  additionalMedicareTax,
  socialSecurityTax,
  waCaresTax,
  waPfmlTax,
  charitableDeduction,
  itemizedDeduction,
  effectiveDeduction,
  recommendedSetAside,
  actualEffectiveRate,
  priorYearSafeHarbor,
  annualSafeHarborTarget,
  quarterlyDueDates,
  quarterlyMinimums,
  savingsBucket,
  taxesStillOwed,
  projectRemaining,
  paycheckColumnTotals,
  computeYearPicture,
  serializePicture,
  previewPaycheckSetAside,
};
