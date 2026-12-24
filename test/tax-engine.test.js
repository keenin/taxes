'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { loadTaxYearConfig } = require('../src/tax-config');
const {
  incomeTaxBracketSlices,
  incomeTaxOnTaxable,
  recommendedSetAside,
  effectiveSaltCap,
  charitableDeduction,
  itemizedDeduction,
  effectiveDeduction,
  qualifiedOvertimePremium,
  qualifiedOvertimeDeduction,
  additionalMedicareTax,
  socialSecurityTax,
  annualSafeHarborTarget,
  quarterlyMinimums,
  savingsBucket,
  taxesStillOwed,
  computeYearPicture,
  paycheckColumnTotals,
  serializePicture,
} = require('../src/tax-engine');

const y2026 = loadTaxYearConfig(2026);
const y2027 = loadTaxYearConfig(2027);

describe('2026 and 2027 brackets', () => {
  it('computes 2026 tax at bracket edges', () => {
    assert.equal(incomeTaxOnTaxable(1240000n, y2026.brackets), 124000n);
    assert.equal(incomeTaxOnTaxable(5040000n, y2026.brackets), 580000n);
    assert.equal(incomeTaxOnTaxable(0n, y2026.brackets), 0n);
  });

  it('computes 2027 tax at bracket edges', () => {
    assert.equal(incomeTaxOnTaxable(1280000n, y2027.brackets), 128000n);
    assert.equal(incomeTaxOnTaxable(5202500n, y2027.brackets), 128000n + 470700n);
  });
});

describe('rate-smoothing set-aside', () => {
  it('uses the estimated rate when actual is lower and subtracts withholding', () => {
    const saved = recommendedSetAside({
      paycheckTaxableCents: 100000n,
      estimatedRate: 18000n,
      actualEffectiveRate: 9000n,
      fedWithheldCents: 10000n,
    });
    assert.equal(saved, 8000n);
  });

  it('uses the actual rate when it exceeds the estimated rate and still subtracts withholding', () => {
    const saved = recommendedSetAside({
      paycheckTaxableCents: 100000n,
      estimatedRate: 18000n,
      actualEffectiveRate: 22000n,
      fedWithheldCents: 10000n,
    });
    assert.equal(saved, 12000n);
  });

  it('handles actual equal to estimated', () => {
    const saved = recommendedSetAside({
      paycheckTaxableCents: 100000n,
      estimatedRate: 18000n,
      actualEffectiveRate: 18000n,
      fedWithheldCents: 5000n,
    });
    assert.equal(saved, 13000n);
  });

  it('returns zero for zero taxable income', () => {
    const saved = recommendedSetAside({
      paycheckTaxableCents: 0n,
      estimatedRate: 18000n,
      actualEffectiveRate: 25000n,
      fedWithheldCents: 1000n,
    });
    assert.equal(saved, 0n);
  });

  it('never recommends a negative set-aside', () => {
    const saved = recommendedSetAside({
      paycheckTaxableCents: 100000n,
      estimatedRate: 18000n,
      actualEffectiveRate: 10000n,
      fedWithheldCents: 50000n,
    });
    assert.equal(saved, 0n);
  });
});

describe('deductions and SALT phase-down', () => {
  it('keeps the 2026 SALT cap at or below the MAGI threshold', () => {
    assert.equal(effectiveSaltCap(50500000n, y2026), 4040000n);
  });

  it('phases the 2026 SALT cap down 30% of MAGI over $505,000', () => {
    assert.equal(effectiveSaltCap(51500000n, y2026), 3740000n);
  });

  it('floors the SALT cap at $10,000', () => {
    assert.equal(effectiveSaltCap(90000000n, y2026), 1000000n);
  });

  it('uses 2027 SALT figures', () => {
    assert.equal(effectiveSaltCap(51005000n, y2027), 4080400n);
  });

  it('builds itemized deduction from mortgage, limited SALT, and other', () => {
    const itemized = itemizedDeduction({
      mortgageInterestCents: 800000n,
      propertyTaxCents: 300000n,
      salesTaxCents: 174600n,
      otherDeductionsCents: 50000n,
      magiCents: 12000000n,
      config: y2026,
    });
    assert.equal(itemized.saltAllowedCents, 474600n);
    assert.equal(itemized.itemizedCents, 1324600n);
  });

  it('adds the allowed charitable amount into the itemized total', () => {
    const itemized = itemizedDeduction({
      mortgageInterestCents: 800000n,
      propertyTaxCents: 300000n,
      salesTaxCents: 174600n,
      otherDeductionsCents: 50000n,
      charitableAllowedCents: 1400000n,
      magiCents: 12000000n,
      config: y2026,
    });
    assert.equal(itemized.itemizedCents, 2724600n);
  });

  it('returns logged, estimated, and standard deductions separately', () => {
    const result = effectiveDeduction({
      itemizedCents: 1000000n,
      estimatedDeductionCents: 1800000n,
      standardDeductionCents: 1610000n,
    });
    assert.equal(result.effectiveDeductionCents, 1800000n);
    assert.equal(result.itemizedCents, 1000000n);
    assert.equal(result.estimatedDeductionCents, 1800000n);
    assert.equal(result.standardDeductionCents, 1610000n);
  });
});

describe('charitable / tithing AGI floor and cash cap', () => {
  it('allows nothing when no charitable contributions are logged', () => {
    const result = charitableDeduction({
      charitablePaidCents: 0n,
      agiCents: 20000000n,
      config: y2026,
    });
    assert.equal(result.charitablePaidCents, 0n);
    assert.equal(result.charitableFloorCents, 100000n);
    assert.equal(result.charitableCapCents, 12000000n);
    assert.equal(result.charitableAllowedCents, 0n);
    assert.equal(result.charitableAgiFloorRate, 500n);
    assert.equal(result.charitableCapApplied, false);
  });

  it('allows nothing when charitable paid is at or below the 0.5% AGI floor', () => {
    const atFloor = charitableDeduction({
      charitablePaidCents: 100000n,
      agiCents: 20000000n,
      config: y2026,
    });
    assert.equal(atFloor.charitableAllowedCents, 0n);
    const belowFloor = charitableDeduction({
      charitablePaidCents: 50000n,
      agiCents: 20000000n,
      config: y2026,
    });
    assert.equal(belowFloor.charitableAllowedCents, 0n);
  });

  it('allows contributions above the 0.5% AGI floor', () => {
    const result = charitableDeduction({
      charitablePaidCents: 1500000n,
      agiCents: 20000000n,
      config: y2026,
    });
    assert.equal(result.charitableFloorCents, 100000n);
    assert.equal(result.charitableAllowedCents, 1400000n);
    assert.equal(result.charitableCapApplied, false);
  });

  it('caps allowed charitable contributions at 60% of AGI', () => {
    const result = charitableDeduction({
      charitablePaidCents: 13000000n,
      agiCents: 20000000n,
      config: y2026,
    });
    assert.equal(result.charitableFloorCents, 100000n);
    assert.equal(result.charitableCapCents, 12000000n);
    assert.equal(result.charitableAllowedCents, 12000000n);
    assert.equal(result.charitableCapApplied, true);
  });

  it('uses 2027 charitable floor and cap rates', () => {
    assert.equal(y2027.charitableAgiFloorRate, 500);
    assert.equal(y2027.charitableAgiCapRate, 60000);
    const result = charitableDeduction({
      charitablePaidCents: 1500000n,
      agiCents: 20000000n,
      config: y2027,
    });
    assert.equal(result.charitableAllowedCents, 1400000n);
  });
});

describe('qualified overtime deduction', () => {
  it('takes one-third of overtime and one-fourth of double time', () => {
    assert.equal(qualifiedOvertimePremium(30000n, 20000n, null), 15000n);
  });

  it('caps at $12,500 and phases out $100 per $1,000 MAGI over $150,000', () => {
    const full = qualifiedOvertimeDeduction(2000000n, 15000000n, y2026);
    assert.equal(full.deductionCents, 1250000n);
    const phased = qualifiedOvertimeDeduction(2000000n, 15100000n, y2026);
    assert.equal(phased.deductionCents, 1240000n);
    const gone = qualifiedOvertimeDeduction(2000000n, 27500000n, y2026);
    assert.equal(gone.deductionCents, 0n);
  });
});

describe('payroll taxes', () => {
  it('computes additional Medicare tax over $200,000', () => {
    assert.equal(additionalMedicareTax(20000000n, y2026), 0n);
    assert.equal(additionalMedicareTax(21000000n, y2026), 9000n);
  });

  it('caps Social Security at the 2026 and 2027 wage bases', () => {
    assert.equal(socialSecurityTax(18450000n, y2026), 1143900n);
    assert.equal(socialSecurityTax(19230000n, y2027), 1192260n);
  });
});

describe('safe harbor and savings bucket', () => {
  it('uses 90% of projected tax when prior-year tax is unset', () => {
    const target = annualSafeHarborTarget({
      projectedTotalFederalTaxCents: 1000000n,
      priorYearTaxCents: 0,
      priorYearAgiOver150k: false,
      config: y2026,
    });
    assert.equal(target, 900000n);
  });

  it('uses 100% or 110% of prior-year tax when that is lower', () => {
    const hundred = annualSafeHarborTarget({
      projectedTotalFederalTaxCents: 1000000n,
      priorYearTaxCents: 800000n,
      priorYearAgiOver150k: false,
      config: y2026,
    });
    assert.equal(hundred, 800000n);
    const oneTen = annualSafeHarborTarget({
      projectedTotalFederalTaxCents: 1000000n,
      priorYearTaxCents: 800000n,
      priorYearAgiOver150k: true,
      config: y2026,
    });
    assert.equal(oneTen, 880000n);
  });

  it('computes quarterly minimums from cumulative targets', () => {
    const rows = quarterlyMinimums({
      year: 2026,
      safeHarborTargetCents: 1000000n,
      withholdingByDueDate: { 1: 100000n, 2: 200000n, 3: 300000n, 4: 400000n },
      paymentsByQuarter: { 1: 50000n, 2: 0n, 3: 0n, 4: 0n },
    });
    assert.equal(rows[0].dueDate, '2026-04-15');
    assert.equal(rows[0].cumulativeTargetCents, 250000n);
    assert.equal(rows[0].minimumDueCents, 100000n);
    assert.equal(rows[1].minimumDueCents, 250000n);
    assert.equal(rows[3].dueDate, '2027-01-15');
  });

  it('computes the tax savings bucket and taxes still owed', () => {
    assert.equal(
      savingsBucket({
        paycheckSavedCents: 500000n,
        quarterlyPaidCents: 100000n,
        creditedInterestCents: 2500n,
      }),
      402500n
    );
    assert.equal(
      taxesStillOwed({
        totalFederalLiabilityCents: 800000n,
        totalFedWithheldCents: 500000n,
        totalQuarterlyPaidCents: 100000n,
      }),
      200000n
    );
  });
});

describe('year picture', () => {
  it('sums unlimited paycheck rows and applies the standard deduction', () => {
    const paychecks = [];
    for (let i = 0; i < 30; i += 1) {
      paychecks.push({
        adviceDate: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`,
        grossCents: 400000,
        fedTaxableCents: 400000,
        fedWithheldCents: 40000,
        fedAddlMedCents: 0,
        overtimeCents: 0,
        doubleTimeCents: 0,
        otPremiumCents: 0,
        savedCents: 20000,
        fedSocialSecCents: 0,
        fedMedicareCents: 0,
        waFliEeCents: 0,
        waMliEeCents: 0,
        waIndustrialCents: 0,
      });
    }
    const picture = computeYearPicture({
      config: y2026,
      mode: 'ytd',
      paychecks,
      deductions: [],
      otherItems: [],
      quarterly: [],
      yearSettings: {
        year: 2026,
        estimatedRate: 18000,
        estimatedDeductionCents: 0,
        priorYearTaxCents: 0,
        priorYearAgiOver150k: false,
        payPeriodsPerYear: 26,
        remainingTaxableOverrideCents: null,
        salesTaxTableCents: 174600,
        useSalesTaxTable: true,
        waPfmlRate: 807,
      },
      asOfDate: '2026-12-23',
    });
    assert.equal(picture.paycheckCount, 30);
    assert.equal(picture.wagesTaxableCents, 12000000n);
    assert.equal(picture.grossTaxableIncomeCents, 12000000n);
    assert.equal(picture.standardDeductionCents, 1610000n);
    assert.equal(picture.taxableIncomeCents, 10390000n);
    assert.equal(picture.paycheckTotals.fedTaxableCents, 12000000n);
    assert.equal(picture.paycheckTotals.fedWithheldCents, 1200000n);
    assert.equal(picture.paycheckTotals.grossCents, 12000000n);
    assert.equal(picture.paycheckTotals.savedCents, 600000n);
    assert.ok(picture.totalFederalLiabilityCents > 0n);
  });
});

function yearSettings(overrides = {}) {
  return {
    year: 2026,
    estimatedRate: 18000,
    estimatedDeductionCents: 0,
    priorYearTaxCents: 0,
    priorYearAgiOver150k: false,
    payPeriodsPerYear: 4,
    remainingTaxableOverrideCents: null,
    salesTaxTableCents: 174600,
    useSalesTaxTable: true,
    waPfmlRate: 807,
    ...overrides,
  };
}

function paycheck(overrides = {}) {
  return {
    adviceDate: '2026-01-16',
    grossCents: 0,
    fedTaxableCents: 0,
    fedWithheldCents: 0,
    fedAddlMedCents: 0,
    overtimeCents: 0,
    doubleTimeCents: 0,
    otPremiumCents: 0,
    savedCents: 0,
    fedSocialSecCents: 0,
    fedMedicareCents: 0,
    waFliEeCents: 0,
    waMliEeCents: 0,
    waIndustrialCents: 0,
    ...overrides,
  };
}

describe('taxable income summary and paycheck totals', () => {
  it('returns zero taxable income and paycheck totals when no paychecks are logged', () => {
    const ytd = computeYearPicture({
      config: y2026,
      mode: 'ytd',
      paychecks: [],
      deductions: [],
      otherItems: [],
      quarterly: [],
      yearSettings: yearSettings(),
      asOfDate: '2026-12-23',
    });
    const projected = computeYearPicture({
      config: y2026,
      mode: 'projected',
      paychecks: [],
      deductions: [],
      otherItems: [],
      quarterly: [],
      yearSettings: yearSettings(),
      asOfDate: '2026-12-23',
    });
    assert.equal(ytd.grossTaxableIncomeCents, 0n);
    assert.equal(ytd.taxableIncomeCents, 0n);
    assert.equal(projected.grossTaxableIncomeCents, 0n);
    assert.equal(projected.taxableIncomeCents, 0n);
    assert.deepEqual(ytd.paycheckTotals, {
      fedTaxableCents: 0n,
      fedWithheldCents: 0n,
      grossCents: 0n,
      savedCents: 0n,
    });
    assert.deepEqual(paycheckColumnTotals([]), ytd.paycheckTotals);
  });

  it('sums multi-paycheck wages, other income, and overtime deduction for YTD and Projected', () => {
    const paychecks = [
      paycheck({
        adviceDate: '2026-01-16',
        grossCents: 2100000,
        fedTaxableCents: 2000000,
        fedWithheldCents: 280000,
        savedCents: 80000,
        otPremiumCents: 90000,
      }),
      paycheck({
        adviceDate: '2026-01-30',
        grossCents: 2150000,
        fedTaxableCents: 2050000,
        fedWithheldCents: 290000,
        savedCents: 82000,
        otPremiumCents: 60000,
      }),
    ];
    const otherItems = [
      { type: 'interest', amountCents: 25000, creditToSavingsBucket: false },
      { type: 'other_income', amountCents: 75000 },
    ];
    const ytd = computeYearPicture({
      config: y2026,
      mode: 'ytd',
      paychecks,
      deductions: [],
      otherItems,
      quarterly: [],
      yearSettings: yearSettings(),
      asOfDate: '2026-12-23',
    });
    const projected = computeYearPicture({
      config: y2026,
      mode: 'projected',
      paychecks,
      deductions: [],
      otherItems,
      quarterly: [],
      yearSettings: yearSettings(),
      asOfDate: '2026-12-23',
    });

    assert.equal(ytd.wagesTaxableCents, 4050000n);
    assert.equal(ytd.grossTaxableIncomeCents, 4150000n);
    assert.equal(ytd.overtimeDeductionCents, 150000n);
    assert.equal(ytd.effectiveDeductionCents, 1610000n);
    assert.equal(ytd.taxableIncomeCents, 2390000n);
    assert.deepEqual(ytd.paycheckTotals, {
      fedTaxableCents: 4050000n,
      fedWithheldCents: 570000n,
      grossCents: 4250000n,
      savedCents: 162000n,
    });

    assert.equal(projected.wagesTaxableCents, 8100000n);
    assert.equal(projected.grossTaxableIncomeCents, 8200000n);
    assert.equal(projected.overtimeDeductionCents, 300000n);
    assert.equal(projected.taxableIncomeCents, 6290000n);
    assert.deepEqual(projected.paycheckTotals, ytd.paycheckTotals);
  });

  it('floors taxable income after deductions at zero', () => {
    const picture = computeYearPicture({
      config: y2026,
      mode: 'ytd',
      paychecks: [
        paycheck({
          grossCents: 420000,
          fedTaxableCents: 400000,
          fedWithheldCents: 50000,
          savedCents: 20000,
          otPremiumCents: 30000,
        }),
      ],
      deductions: [],
      otherItems: [{ type: 'other_income', amountCents: 12500 }],
      quarterly: [],
      yearSettings: yearSettings(),
      asOfDate: '2026-12-23',
    });
    assert.equal(picture.grossTaxableIncomeCents, 412500n);
    assert.equal(picture.overtimeDeductionCents, 30000n);
    assert.equal(picture.taxableIncomeCents, 0n);
  });
});

function sliceTaxSum(slices) {
  let total = 0n;
  let taxed = 0n;
  for (const slice of slices) {
    total += slice.taxCents;
    taxed += slice.taxedCents;
  }
  return { total, taxed };
}

describe('1040 breakdown', () => {
  it('returns bracket slices whose tax sums to regular income tax', () => {
    const atEdge = incomeTaxBracketSlices(5040000n, y2026.brackets);
    const sums = sliceTaxSum(atEdge.slices);
    assert.equal(atEdge.slices.length, y2026.brackets.length);
    assert.equal(atEdge.taxCents, 580000n);
    assert.equal(sums.total, atEdge.taxCents);
    assert.equal(sums.taxed, 5040000n);
    assert.equal(incomeTaxOnTaxable(5040000n, y2026.brackets), atEdge.taxCents);
    assert.equal(atEdge.slices[0].fromCents, 0n);
    assert.equal(atEdge.slices[0].upToCents, 1240000n);
    assert.equal(atEdge.slices[0].taxedCents, 1240000n);
    assert.equal(atEdge.slices[0].taxCents, 124000n);
    assert.equal(atEdge.slices[1].taxedCents, 3800000n);
    assert.equal(atEdge.slices[2].taxedCents, 0n);
  });

  it('builds a YTD and Projected Form 1040 worksheet from integer-cent engine fields', () => {
    const paychecks = [
      paycheck({
        adviceDate: '2026-01-16',
        grossCents: 2100000,
        fedTaxableCents: 2000000,
        fedWithheldCents: 280000,
        fedAddlMedCents: 0,
        savedCents: 80000,
        otPremiumCents: 90000,
      }),
      paycheck({
        adviceDate: '2026-01-30',
        grossCents: 2150000,
        fedTaxableCents: 2050000,
        fedWithheldCents: 290000,
        fedAddlMedCents: 0,
        savedCents: 82000,
        otPremiumCents: 60000,
      }),
    ];
    const otherItems = [
      { type: 'interest', amountCents: 25000, creditToSavingsBucket: false },
      { type: 'other_income', amountCents: 75000 },
      { type: 'adjustment', amountCents: 10000 },
      { type: 'credit', amountCents: 5000 },
    ];
    const deductions = [
      { category: 'mortgage_interest', amountCents: 200000 },
      { category: 'property_tax', amountCents: 150000 },
      { category: 'other', amountCents: 25000 },
    ];
    const quarterly = [{ quarter: 1, amountPaidCents: 40000 }];
    const ytd = computeYearPicture({
      config: y2026,
      mode: 'ytd',
      paychecks,
      deductions,
      otherItems,
      quarterly,
      yearSettings: yearSettings({
        estimatedDeductionCents: 0,
        priorYearTaxCents: 200000,
        priorYearAgiOver150k: true,
        useSalesTaxTable: true,
      }),
      asOfDate: '2026-12-23',
    });
    const projected = computeYearPicture({
      config: y2026,
      mode: 'projected',
      paychecks,
      deductions,
      otherItems,
      quarterly,
      yearSettings: yearSettings({
        estimatedDeductionCents: 0,
        priorYearTaxCents: 200000,
        priorYearAgiOver150k: true,
        useSalesTaxTable: true,
      }),
      asOfDate: '2026-12-23',
    });

    const f = ytd.form1040;
    assert.equal(f.wagesTaxableCents, 4050000n);
    assert.equal(f.interestCents, 25000n);
    assert.equal(f.otherIncomeCents, 75000n);
    assert.equal(f.totalIncomeCents, 4150000n);
    assert.equal(f.adjustmentsCents, 10000n);
    assert.equal(f.agiCents, 4140000n);
    assert.equal(f.mortgageInterestCents, 200000n);
    assert.equal(f.propertyTaxCents, 150000n);
    assert.equal(f.salesTaxUsedCents, 174600n);
    assert.equal(f.saltPaidCents, 324600n);
    assert.equal(f.saltAllowedCents, 324600n);
    assert.equal(f.otherItemizedCents, 25000n);
    assert.equal(f.charitablePaidCents, 0n);
    assert.equal(f.charitableAllowedCents, 0n);
    assert.equal(f.itemizedCents, 549600n);
    assert.equal(f.standardDeductionCents, 1610000n);
    assert.equal(f.deductionUsedCents, 1610000n);
    assert.equal(f.deductionSource, 'standard');
    assert.equal(f.overtimePremiumCents, 150000n);
    assert.equal(f.overtimeCapCents, 1250000n);
    assert.equal(f.overtimeCappedPremiumCents, 150000n);
    assert.equal(f.overtimePhaseoutReductionCents, 0n);
    assert.equal(f.overtimeDeductionCents, 150000n);
    assert.equal(f.taxableIncomeCents, 2380000n);
    const ytdSlices = sliceTaxSum(f.bracketSlices);
    assert.equal(ytdSlices.total, f.bracketTaxTotalCents);
    assert.equal(f.bracketTaxTotalCents, f.incomeTaxBeforeCreditsCents);
    assert.equal(f.incomeTaxCents, f.incomeTaxBeforeCreditsCents - 5000n);
    assert.equal(f.additionalMedicareTaxCents, 0n);
    assert.equal(f.totalFederalLiabilityCents, f.incomeTaxCents + f.additionalMedicareTaxCents);
    assert.equal(f.fedWithheldCents, 570000n);
    assert.equal(f.quarterlyPaidCents, 40000n);
    assert.equal(f.totalPaidCents, 610000n);
    assert.equal(f.priorYearSafeHarborCents, 220000n);
    assert.equal(f.safeHarborTargetCents, ytd.safeHarborTargetCents);
    assert.equal(
      f.safeHarborTargetCents,
      f.currentYearSafeHarborCents < f.priorYearSafeHarborCents
        ? f.currentYearSafeHarborCents
        : f.priorYearSafeHarborCents
    );

    const p = projected.form1040;
    assert.equal(p.wagesTaxableCents, 8100000n);
    assert.equal(p.totalIncomeCents, 8200000n);
    assert.equal(p.agiCents, 8190000n);
    assert.equal(p.overtimePremiumCents, 300000n);
    assert.equal(p.overtimeDeductionCents, 300000n);
    assert.equal(p.taxableIncomeCents, 6280000n);
    const projectedSlices = sliceTaxSum(p.bracketSlices);
    assert.equal(projectedSlices.total, p.bracketTaxTotalCents);
    assert.equal(p.totalFederalLiabilityCents, projected.totalFederalLiabilityCents);
    assert.equal(p.fedWithheldCents, projected.fedWithheldCents);
    assert.ok(p.fedWithheldCents > f.fedWithheldCents);

    const serialized = serializePicture(ytd);
    assert.equal(typeof serialized.form1040.totalIncomeCents, 'number');
    assert.equal(typeof serialized.form1040.bracketSlices[0].taxCents, 'number');
    assert.equal(serialized.form1040.taxableIncomeCents, 2380000);
  });

  it('applies the overtime MAGI phaseout and additional Medicare tax on the worksheet', () => {
    const picture = computeYearPicture({
      config: y2026,
      mode: 'ytd',
      paychecks: [
        paycheck({
          grossCents: 21000000,
          fedTaxableCents: 20000000,
          fedWithheldCents: 3000000,
          fedAddlMedCents: 9000,
          otPremiumCents: 2000000,
        }),
      ],
      deductions: [],
      otherItems: [],
      quarterly: [],
      yearSettings: yearSettings({ payPeriodsPerYear: 1 }),
      asOfDate: '2026-12-23',
    });
    const f = picture.form1040;
    assert.equal(f.overtimePremiumCents, 2000000n);
    assert.equal(f.overtimeCappedPremiumCents, 1250000n);
    assert.equal(f.overtimeMagiCents, 20000000n);
    assert.equal(f.overtimePhaseoutReductionCents, 500000n);
    assert.equal(f.overtimeDeductionCents, 750000n);
    assert.equal(f.additionalMedicareWagesOverThresholdCents, 1000000n);
    assert.equal(f.additionalMedicareTaxCents, 9000n);
    assert.equal(f.totalFederalLiabilityCents, f.incomeTaxCents + 9000n);
    const sums = sliceTaxSum(f.bracketSlices);
    assert.equal(sums.total, f.incomeTaxBeforeCreditsCents);
    assert.equal(sums.taxed, f.taxableIncomeCents);
  });

  it('includes allowed charitable contributions in YTD and Projected Schedule A totals', () => {
    const paychecks = [
      paycheck({
        adviceDate: '2026-01-16',
        grossCents: 20000000,
        fedTaxableCents: 20000000,
        fedWithheldCents: 3000000,
      }),
    ];
    const deductions = [{ category: 'charitable', amountCents: 1500000 }];
    const ytd = computeYearPicture({
      config: y2026,
      mode: 'ytd',
      paychecks,
      deductions,
      otherItems: [],
      quarterly: [],
      yearSettings: yearSettings({ payPeriodsPerYear: 2, useSalesTaxTable: false }),
      asOfDate: '2026-12-23',
    });
    const projected = computeYearPicture({
      config: y2026,
      mode: 'projected',
      paychecks,
      deductions,
      otherItems: [],
      quarterly: [],
      yearSettings: yearSettings({ payPeriodsPerYear: 2, useSalesTaxTable: false }),
      asOfDate: '2026-12-23',
    });
    assert.equal(ytd.agiCents, 20000000n);
    assert.equal(ytd.charitablePaidCents, 1500000n);
    assert.equal(ytd.charitableFloorCents, 100000n);
    assert.equal(ytd.charitableAllowedCents, 1400000n);
    assert.equal(ytd.itemizedCents, 1400000n);
    assert.equal(ytd.form1040.charitableAllowedCents, 1400000n);
    assert.equal(ytd.form1040.itemizedCents, 1400000n);
    assert.equal(projected.agiCents, 40000000n);
    assert.equal(projected.charitableFloorCents, 200000n);
    assert.equal(projected.charitableAllowedCents, 1300000n);
    assert.equal(projected.itemizedCents, 1300000n);
    assert.equal(projected.form1040.charitableFloorCents, 200000n);
    assert.equal(projected.form1040.charitableAllowedCents, 1300000n);
  });
});
