'use strict';

const state = {
  version: '0.4.0',
  year: 2026,
  mode: 'ytd',
  textSize: 'large',
  years: [],
  current: null,
  deductionFilter: 'all',
  preview: null,
  pendingPaycheck: null,
  pendingBatch: null,
};

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseMoneyToCents(input) {
  if (input === null || input === undefined) throw new Error('Enter an amount');
  let s = String(input).trim();
  if (s === '') throw new Error('Enter an amount');
  s = s.replace(/[$,\s]/g, '');
  let negative = false;
  if (s.startsWith('-')) {
    negative = true;
    s = s.slice(1);
  }
  if (!/^\d*\.?\d*$/.test(s) || s === '.' || s === '') throw new Error(`Invalid amount: ${input}`);
  const parts = s.split('.');
  const wholeRaw = parts[0] === '' ? '0' : parts[0];
  let frac = parts.length === 2 ? parts[1] : '';
  if (frac.length === 0) frac = '00';
  else if (frac.length === 1) frac = `${frac}0`;
  else if (frac.length > 2) {
    if (frac[2] >= '5') {
      const bumped = (BigInt(frac.slice(0, 2)) + 1n).toString().padStart(2, '0');
      frac = bumped.slice(-2);
    } else frac = frac.slice(0, 2);
  }
  let cents = Number(BigInt(wholeRaw) * 100n + BigInt(frac));
  return negative ? -cents : cents;
}

function formatCents(cents) {
  let n = BigInt(cents || 0);
  const negative = n < 0n;
  if (negative) n = -n;
  const dollars = n / 100n;
  const rem = n % 100n;
  const grouped = dollars.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}$${grouped}.${rem.toString().padStart(2, '0')}`;
}

function formatRate(rate) {
  let n = BigInt(rate || 0);
  const whole = n / 1000n;
  const frac = (n % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}%` : `${whole}%`;
}

function centsInput(cents) {
  let n = BigInt(cents || 0);
  const negative = n < 0n;
  if (negative) n = -n;
  return `${negative ? '-' : ''}${n / 100n}.${(n % 100n).toString().padStart(2, '0')}`;
}

function announce(message) {
  $('status-live').textContent = message;
}

function showBanner(message) {
  const banner = $('banner');
  if (!message) {
    banner.hidden = true;
    banner.textContent = '';
    return;
  }
  banner.hidden = false;
  banner.textContent = message;
}

async function api(path, options = {}) {
  const res = await fetch(path, options);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

function applyTextSize(size) {
  state.textSize = size || 'large';
  document.documentElement.setAttribute('data-text', state.textSize);
}

function setView(name) {
  document.querySelectorAll('.view').forEach((el) => {
    el.hidden = el.id !== `view-${name}`;
  });
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.view === name);
  });
}

function fillYearSelect() {
  const select = $('year-select');
  select.innerHTML = state.years
    .map((y) => `<option value="${y.year}">${y.year}</option>`)
    .join('');
  select.value = String(state.year);
}

function nextQuarter(picture) {
  const today = new Date().toISOString().slice(0, 10);
  return (picture.quarters || []).find((q) => q.dueDate >= today) || picture.quarters[picture.quarters.length - 1];
}

function renderStatus() {
  const picture = state.current.picture;
  $('gross-taxable-income').textContent = formatCents(picture.grossTaxableIncomeCents);
  $('taxable-after-deductions').textContent = `After deductions ${formatCents(picture.taxableIncomeCents)}`;
  $('bucket-balance').textContent = formatCents(picture.savingsBucketCents);
  const owed = picture.taxesStillOwedCents > 0 ? picture.taxesStillOwedCents : 0;
  const ahead = picture.savingsBucketCents - owed;
  $('bucket-ahead').textContent =
    ahead >= 0 ? `Ahead ${formatCents(ahead)}` : `Behind ${formatCents(-ahead)}`;
  const next = nextQuarter(picture);
  $('next-quarter-due').textContent = formatCents(next.minimumDueCents);
  $('next-quarter-date').textContent = next.label;
  $('rate-compare').textContent = `${formatRate(picture.estimatedRate)} vs ${formatRate(picture.actualEffectiveRate)}`;
  $('marginal-bracket').textContent = `Marginal ${formatRate(picture.marginalRate)}`;
}

function categoryLabel(category) {
  return {
    mortgage_interest: 'Mortgage interest',
    property_tax: 'Property tax',
    sales_tax: 'Sales tax',
    charitable: 'Charitable / Tithing',
    other: 'Other',
  }[category] || category;
}

function typeLabel(type) {
  return {
    interest: 'Interest / 1099-INT',
    other_income: 'Other Taxable Income',
    adjustment: 'Above-the-Line Adjustment',
    credit: 'Tax Credit',
  }[type] || type;
}

function renderPaychecks() {
  const tbody = $('paychecks-table').querySelector('tbody');
  const rows = state.current.paychecks;
  const totals = (state.current.picture && state.current.picture.paycheckTotals) || {
    fedTaxableCents: 0,
    fedWithheldCents: 0,
    grossCents: 0,
    savedCents: 0,
  };
  $('paychecks-total-taxable').textContent = formatCents(totals.fedTaxableCents);
  $('paychecks-total-withheld').textContent = formatCents(totals.fedWithheldCents);
  $('paychecks-total-gross').textContent = formatCents(totals.grossCents);
  $('paychecks-total-saved').textContent = formatCents(totals.savedCents);
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="7">No paychecks logged yet.</td></tr>';
    return;
  }
  tbody.innerHTML = rows
    .map(
      (p) => `<tr>
        <td>${escapeHtml(p.adviceDate)}</td>
        <td>${escapeHtml(p.adviceNumber || '—')}</td>
        <td>${formatCents(p.fedTaxableCents)}</td>
        <td>${formatCents(p.fedWithheldCents)}</td>
        <td>${formatCents(p.grossCents)}</td>
        <td>${formatCents(p.savedCents)}</td>
        <td>
          <button type="button" data-edit-paycheck="${p.id}">Edit</button>
          <button type="button" data-del-paycheck="${p.id}">Delete</button>
        </td>
      </tr>`
    )
    .join('');
}

function renderQuarterly() {
  const picture = state.current.picture;
  $('safe-harbor-note').textContent = `Safe-harbor target ${formatCents(picture.safeHarborTargetCents)}. Minimum due uses year-to-date withholding and earlier quarterly payments.`;
  const tbody = $('quarterly-table').querySelector('tbody');
  tbody.innerHTML = picture.quarters
    .map((q) => {
      const stored = state.current.quarterly.find((row) => row.quarter === q.quarter) || {};
      return `<tr>
        <td>${escapeHtml(q.label)}</td>
        <td>${formatCents(q.cumulativeTargetCents)}</td>
        <td>${formatCents(q.minimumDueCents)}</td>
        <td><input data-q-paid="${q.quarter}" type="text" inputmode="decimal" value="${centsInput(stored.amountPaidCents || 0)}"></td>
        <td><input data-q-date="${q.quarter}" type="date" value="${escapeHtml(stored.datePaid || '')}"></td>
        <td><button type="button" data-save-quarter="${q.quarter}">Save</button></td>
      </tr>`;
    })
    .join('');
}

function renderDeductions() {
  const picture = state.current.picture;
  const items = [
    ['Itemized', picture.itemizedCents, picture.deductionSource === 'itemized'],
    ['Estimated', picture.estimatedDeductionCents, picture.deductionSource === 'estimated'],
    ['Standard', picture.standardDeductionCents, picture.deductionSource === 'standard'],
  ];
  $('deduction-compare').innerHTML = items
    .map(
      ([label, cents, active]) =>
        `<div class="compare-item${active ? ' active' : ''}"><strong>${label}</strong><div>${formatCents(cents)}</div></div>`
    )
    .join('');
  $('estimated-deduction').value = centsInput(state.current.yearSettings.estimatedDeductionCents);
  $('sales-table').checked = Boolean(state.current.yearSettings.useSalesTaxTable);
  $('sales-logged').checked = !state.current.yearSettings.useSalesTaxTable;
  $('ded-filter').value = state.deductionFilter;

  const floorRate = formatRate(picture.charitableAgiFloorRate);
  const capNote = picture.charitableCapApplied
    ? `<p class="hint">The ${formatRate(picture.charitableAgiCapRate)} of AGI cash contribution cap limited the Schedule A amount to ${formatCents(picture.charitableCapCents)}.</p>`
    : `<p class="hint">Cash contributions are also limited to ${formatRate(picture.charitableAgiCapRate)} of AGI (${formatCents(picture.charitableCapCents)}).</p>`;
  $('charitable-summary').innerHTML = `
    <h3>Charitable / Tithing</h3>
    <div class="form1040-lines">
      ${form1040Line('Charitable / Tithing paid', formatCents(picture.charitablePaidCents))}
      ${form1040Line(`${floorRate} of AGI floor`, formatCents(picture.charitableFloorCents))}
      ${form1040Line('Deductible amount allowed on Schedule A', formatCents(picture.charitableAllowedCents), 'total')}
    </div>
    ${capNote}
  `;

  const tbody = $('deductions-table').querySelector('tbody');
  const rows = state.current.deductions.filter(
    (d) => state.deductionFilter === 'all' || d.category === state.deductionFilter
  );
  tbody.innerHTML = rows.length
    ? rows
        .map(
          (d) => `<tr>
            <td data-label="Date">${escapeHtml(d.date)}</td>
            <td data-label="Category">${escapeHtml(categoryLabel(d.category))}</td>
            <td data-label="Amount">${formatCents(d.amountCents)}</td>
            <td data-label="Note">${escapeHtml(d.note || '—')}</td>
            <td data-label="Actions">
              <button type="button" data-edit-deduction="${d.id}">Edit</button>
              <button type="button" data-del-deduction="${d.id}">Delete</button>
            </td>
          </tr>`
        )
        .join('')
    : `<tr><td colspan="5">${
        state.current.deductions.length
          ? 'No deductions match this category filter.'
          : 'No deductions logged yet.'
      }</td></tr>`;

  const otherBody = $('other-table').querySelector('tbody');
  const others = state.current.otherItems;
  otherBody.innerHTML = others.length
    ? others
        .map(
          (item) => `<tr>
            <td data-label="Date">${escapeHtml(item.date)}</td>
            <td data-label="Type">${escapeHtml(typeLabel(item.type))}</td>
            <td data-label="Amount">${formatCents(item.amountCents)}</td>
            <td data-label="Note">${escapeHtml(item.note || '—')}</td>
            <td data-label="Bucket">${item.creditToSavingsBucket ? 'Yes' : '—'}</td>
            <td data-label="Actions">
              <button type="button" data-edit-other="${item.id}">Edit</button>
              <button type="button" data-del-other="${item.id}">Delete</button>
            </td>
          </tr>`
        )
        .join('')
    : '<tr><td colspan="6">No other tax items logged yet.</td></tr>';
}

function meter(current, cap) {
  if (!cap) return 0;
  const pct = Number((BigInt(current) * 100n) / BigInt(cap));
  return Math.max(0, Math.min(100, pct));
}

function deductionSourceLabel(source) {
  return {
    itemized: 'Schedule A itemized',
    estimated: 'Estimated deduction',
    standard: 'Standard deduction',
  }[source] || source;
}

function form1040Line(label, amount, extraClass) {
  return `<div class="form1040-line${extraClass ? ` ${extraClass}` : ''}"><span class="label">${escapeHtml(label)}</span><span class="amount">${escapeHtml(amount)}</span></div>`;
}

function bracketRangeLabel(slice) {
  if (slice.upToCents === null || slice.upToCents === undefined) {
    return `Over ${formatCents(slice.fromCents)}`;
  }
  return `${formatCents(slice.fromCents)} – ${formatCents(slice.upToCents)}`;
}

function renderForm1040() {
  const picture = state.current.picture;
  const f = picture.form1040 || {};
  $('form1040-mode-note').textContent =
    picture.mode === 'projected'
      ? 'Showing projected full-year figures.'
      : 'Showing year-to-date figures.';

  const deductionCards = [
    ['Schedule A itemized', f.itemizedCents, f.deductionSource === 'itemized'],
    ['Estimated deduction', f.estimatedDeductionCents, f.deductionSource === 'estimated'],
    ['Standard deduction', f.standardDeductionCents, f.deductionSource === 'standard'],
  ]
    .map(
      ([label, cents, active]) =>
        `<div class="compare-item${active ? ' active' : ''}"><strong>${label}</strong><div>${formatCents(cents)}</div></div>`
    )
    .join('');

  const bracketRows = (f.bracketSlices || [])
    .map(
      (slice) => `<tr>
        <td data-label="Bracket range">${escapeHtml(bracketRangeLabel(slice))}</td>
        <td data-label="Dollars taxed">${formatCents(slice.taxedCents)}</td>
        <td data-label="Rate">${formatRate(slice.rate)}</td>
        <td data-label="Tax">${formatCents(slice.taxCents)}</td>
      </tr>`
    )
    .join('');

  const priorSafeHarbor =
    f.priorYearSafeHarborCents === null || f.priorYearSafeHarborCents === undefined
      ? 'Not set'
      : formatCents(f.priorYearSafeHarborCents);
  const overpaid = (f.overpaidCents || 0) > 0;
  const balanceLabel = overpaid ? 'Overpaid' : 'Remaining taxes owed';
  const balanceAmount = formatCents(overpaid ? f.overpaidCents : f.remainingOwedCents);

  $('form1040-breakdown').innerHTML = `
    <section class="form1040-section">
      <h3>Income</h3>
      <div class="form1040-lines">
        ${form1040Line('W-2 federal taxable wages', formatCents(f.wagesTaxableCents))}
        ${form1040Line('Interest (1099-INT)', formatCents(f.interestCents))}
        ${form1040Line('Other taxable income', formatCents(f.otherIncomeCents))}
        ${form1040Line('Total income', formatCents(f.totalIncomeCents), 'total')}
      </div>
    </section>
    <section class="form1040-section">
      <h3>Adjustments and AGI</h3>
      <div class="form1040-lines">
        ${form1040Line('Total income', formatCents(f.totalIncomeCents))}
        ${form1040Line('Above-the-line adjustments', formatCents(f.adjustmentsCents))}
        ${form1040Line('Adjusted gross income', formatCents(f.agiCents), 'total')}
      </div>
    </section>
    <section class="form1040-section">
      <h3>Deductions</h3>
      <div class="form1040-lines">
        ${form1040Line('Mortgage interest', formatCents(f.mortgageInterestCents))}
        ${form1040Line('Property tax', formatCents(f.propertyTaxCents))}
        ${form1040Line('Sales tax used', formatCents(f.salesTaxUsedCents))}
        ${form1040Line('SALT paid (property + sales)', formatCents(f.saltPaidCents))}
        ${form1040Line('SALT cap', formatCents(f.saltCapCents))}
        ${form1040Line('SALT allowed', formatCents(f.saltAllowedCents))}
        ${form1040Line('Charitable / Tithing paid', formatCents(f.charitablePaidCents))}
        ${form1040Line(`Minus ${formatRate(f.charitableAgiFloorRate)} of AGI floor`, formatCents(f.charitableFloorCents))}
        ${form1040Line('Charitable / Tithing allowed on Schedule A', formatCents(f.charitableAllowedCents))}
        ${
          f.charitableCapApplied
            ? form1040Line(
                `${formatRate(f.charitableAgiCapRate)} of AGI cash cap applied`,
                formatCents(f.charitableCapCents)
              )
            : ''
        }
        ${form1040Line('Other itemized deductions', formatCents(f.otherItemizedCents))}
        ${form1040Line('Schedule A itemized total', formatCents(f.itemizedCents), 'total')}
      </div>
      <div class="form1040-compare">${deductionCards}</div>
      <div class="form1040-lines">
        ${form1040Line(`Deduction used (${deductionSourceLabel(f.deductionSource)})`, formatCents(f.deductionUsedCents), 'total')}
      </div>
    </section>
    <section class="form1040-section">
      <h3>Schedule 1-A qualified overtime deduction</h3>
      <div class="form1040-lines">
        ${form1040Line('FLSA 0.5x overtime premium', formatCents(f.overtimePremiumCents))}
        ${form1040Line('Statutory cap', formatCents(f.overtimeCapCents))}
        ${form1040Line('Premium after cap', formatCents(f.overtimeCappedPremiumCents))}
        ${form1040Line('MAGI', formatCents(f.overtimeMagiCents))}
        ${form1040Line('Phaseout starts above', formatCents(f.overtimePhaseDownStartCents))}
        ${form1040Line('MAGI phaseout reduction', formatCents(f.overtimePhaseoutReductionCents))}
        ${form1040Line('Qualified overtime deduction applied', formatCents(f.overtimeDeductionCents), 'total')}
      </div>
    </section>
    <section class="form1040-section">
      <h3>Taxable income</h3>
      <div class="form1040-lines">
        ${form1040Line('Adjusted gross income', formatCents(f.agiCents))}
        ${form1040Line('Deduction used', formatCents(f.deductionUsedCents))}
        ${form1040Line('Qualified overtime deduction', formatCents(f.overtimeDeductionCents))}
        ${form1040Line('Taxable income (floored at $0)', formatCents(f.taxableIncomeCents), 'total')}
      </div>
    </section>
    <section class="form1040-section">
      <h3>Bracket-by-bracket tax</h3>
      <div class="table-wrap">
        <table id="form1040-brackets">
          <thead>
            <tr>
              <th>Bracket range</th>
              <th>Dollars taxed</th>
              <th>Rate</th>
              <th>Tax</th>
            </tr>
          </thead>
          <tbody>${bracketRows}</tbody>
          <tfoot>
            <tr>
              <th colspan="3" scope="row">Regular federal income tax</th>
              <td data-label="Tax">${formatCents(f.bracketTaxTotalCents)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
    <section class="form1040-section">
      <h3>Other taxes and credits</h3>
      <div class="form1040-lines">
        ${form1040Line('Regular federal income tax', formatCents(f.incomeTaxBeforeCreditsCents))}
        ${form1040Line('Tax credits', formatCents(f.creditsCents))}
        ${form1040Line('Income tax after credits', formatCents(f.incomeTaxCents))}
        ${form1040Line('Medicare wages', formatCents(f.medicareWagesCents))}
        ${form1040Line('Additional Medicare threshold', formatCents(f.additionalMedicareThresholdCents))}
        ${form1040Line('Medicare wages over threshold', formatCents(f.additionalMedicareWagesOverThresholdCents))}
        ${form1040Line(`Additional Medicare tax (${formatRate(f.additionalMedicareRate)})`, formatCents(f.additionalMedicareTaxCents))}
        ${form1040Line('Total federal tax liability', formatCents(f.totalFederalLiabilityCents), 'total')}
      </div>
    </section>
    <section class="form1040-section">
      <h3>Payments and balance</h3>
      <div class="form1040-lines">
        ${form1040Line('Federal withholding', formatCents(f.fedWithheldCents))}
        ${form1040Line('Federal additional Medicare withheld', formatCents(f.additionalMedicareWithheldCents))}
        ${form1040Line('Quarterly payments', formatCents(f.quarterlyPaidCents))}
        ${form1040Line('Total paid', formatCents(f.totalPaidCents), 'total')}
        ${form1040Line(balanceLabel, balanceAmount, 'total')}
        ${form1040Line(`${formatRate(f.currentYearSafeHarborRate)} of current-year tax`, formatCents(f.currentYearSafeHarborCents))}
        ${form1040Line('Prior-year tax', formatCents(f.priorYearTaxCents))}
        ${form1040Line(`${formatRate(f.priorYearSafeHarborRate)} of prior-year tax`, priorSafeHarbor)}
        ${form1040Line('Safe-harbor target', formatCents(f.safeHarborTargetCents), 'total')}
      </div>
    </section>
  `;
}

function renderPayroll() {
  const p = state.current.picture;
  const pfmlWithheld = (p.waFliWithheldCents || 0) + (p.waMliWithheldCents || 0);
  const blocks = [
    ['Social Security wage base', `${formatCents(p.medicareWagesCents)} of ${formatCents(p.socialSecurityWageBaseCents)}`, `Expected tax ${formatCents(p.socialSecurityExpectedCents)}; withheld ${formatCents(p.socialSecurityWithheldCents)}`, meter(p.medicareWagesCents, p.socialSecurityWageBaseCents)],
    ['Additional Medicare Tax', `${formatCents(p.additionalMedicareTaxCents)} due over $200,000`, `Fed Addl Med withheld ${formatCents(p.additionalMedicareWithheldCents)}`, meter(p.medicareWagesCents, 20000000)],
    ['WA PFML (FLI + MLI)', `${formatCents(pfmlWithheld)} withheld`, `Expected employee share ${formatCents(p.waPfmlExpectedCents)} at ${formatRate(p.waPfmlRate)}`, meter(pfmlWithheld, p.waPfmlExpectedCents || 1)],
    ['WA Cares 0.58%', `${formatCents(p.waCaresExpectedCents)} expected`, 'Uncapped on Medicare wages / gross', 100],
    ['WA L&I (WA WA INDUSTRIAL)', `${formatCents(p.waIndustrialWithheldCents)} withheld YTD`, 'Logged from pay stubs', 100],
    ['Qualified overtime deduction', `${formatCents(p.overtimeDeductionCents)} allowed`, `Premium ${formatCents(p.overtimePremiumCents)}; cap ${formatCents(p.overtimeCapCents)} with MAGI phaseout`, meter(p.overtimeDeductionCents, p.overtimeCapCents)],
  ];
  $('payroll-grid').innerHTML = blocks
    .map(
      ([title, value, sub, pct]) => `<article class="payroll-item">
        <h3>${title}</h3>
        <p>${value}</p>
        <p class="hint">${sub}</p>
        <div class="meter" aria-hidden="true"><span style="width:${pct}%"></span></div>
      </article>`
    )
    .join('');
}

function renderAll() {
  fillYearSelect();
  $('mode-ytd').setAttribute('aria-pressed', state.mode === 'ytd' ? 'true' : 'false');
  $('mode-projected').setAttribute('aria-pressed', state.mode === 'projected' ? 'true' : 'false');
  $('footer-version').textContent = `Version ${state.version}`;
  $('settings-version').textContent = `Version ${state.version}`;
  renderStatus();
  renderPaychecks();
  renderQuarterly();
  renderDeductions();
  renderForm1040();
  renderPayroll();
}

async function refresh() {
  const data = await api(`/api/bootstrap?mode=${encodeURIComponent(state.mode)}`);
  state.version = data.version;
  state.year = data.selectedYear;
  state.years = data.years;
  state.mode = data.viewMode || state.mode;
  applyTextSize(data.textSize);
  const current = await api(`/api/years/${state.year}?mode=${encodeURIComponent(state.mode)}`);
  state.current = current;
  renderAll();
}

function showPreview(paycheck, preview, parsed, warnings) {
  state.pendingPaycheck = paycheck;
  state.preview = preview;
  $('preview-panel').hidden = false;
  $('hero-readout').textContent = `Put ${formatCents(preview.recommendedSetAsideCents)} into savings`;
  $('saved-amount').value = centsInput(preview.recommendedSetAsideCents);
  const bits = [
    paycheck.adviceDate ? `Date ${paycheck.adviceDate}` : null,
    paycheck.adviceNumber ? `Advice # ${paycheck.adviceNumber}` : null,
    `Fed Taxable ${formatCents(paycheck.fedTaxableCents)}`,
    `Fed Withheld ${formatCents(paycheck.fedWithheldCents)}`,
    paycheck.grossCents || paycheck.grossCents === 0 ? `Gross ${formatCents(paycheck.grossCents)}` : null,
    `Smoothing rate ${formatRate(preview.smoothingRate)}`,
  ].filter(Boolean);
  $('parsed-preview').innerHTML = bits.map((b) => `<div>${escapeHtml(b)}</div>`).join('');
  if (parsed && parsed.ytd) {
    $('parsed-preview').innerHTML += `<div>Stub YTD Fed Taxable ${formatCents(parsed.ytd.fedTaxableGrossCents)}</div>`;
  }
  const warnEl = $('ytd-warnings');
  if (warnings && warnings.length) {
    warnEl.hidden = false;
    warnEl.innerHTML = warnings.map((w) => `<div>${escapeHtml(w.message)}</div>`).join('');
  } else {
    warnEl.hidden = true;
    warnEl.innerHTML = '';
  }
}

async function previewManual(event) {
  event.preventDefault();
  showBanner('');
  try {
    const paycheck = {
      adviceDate: $('manual-date').value,
      fedTaxableCents: parseMoneyToCents($('manual-taxable').value),
      fedWithheldCents: parseMoneyToCents($('manual-withheld').value),
      grossCents: $('manual-gross').value ? parseMoneyToCents($('manual-gross').value) : 0,
      otPremiumCents: $('manual-ot').value ? parseMoneyToCents($('manual-ot').value) : 0,
    };
    if (!paycheck.grossCents) paycheck.grossCents = paycheck.fedTaxableCents;
    const preview = await api(`/api/years/${state.year}/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(paycheck),
    });
    showPreview(paycheck, preview, null, []);
  } catch (err) {
    showBanner(err.message);
  }
}

function isPdfFile(file) {
  const name = String(file && file.name ? file.name : '').toLowerCase();
  const type = String(file && file.type ? file.type : '').toLowerCase();
  return name.endsWith('.pdf') || type === 'application/pdf';
}

function setParseProgress(message) {
  const el = $('parse-progress');
  if (!message) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.hidden = false;
  el.textContent = message;
  announce(message);
}

function hideBatchPreview() {
  state.pendingBatch = null;
  $('batch-panel').hidden = true;
}

function hideSinglePreview() {
  state.pendingPaycheck = null;
  $('preview-panel').hidden = true;
}

async function parseOnePdf(file) {
  if (!isPdfFile(file)) throw new Error('Please choose a PDF pay stub.');
  if (file.size > 10 * 1024 * 1024) throw new Error(`${file.name || 'PDF'} is larger than 10 MB.`);
  const body = new FormData();
  body.append('file', file);
  body.append('year', String(state.year));
  return api(`/api/paystubs/parse?year=${state.year}`, { method: 'POST', body });
}

async function parsePdf(file) {
  showBanner('');
  hideBatchPreview();
  if (!file) throw new Error('Please choose a PDF pay stub.');
  setParseProgress('Parsing pay stub…');
  try {
    const result = await parseOnePdf(file);
    showPreview(result.paycheck, result.preview, result.parsed, result.warnings);
    announce('Pay stub parsed');
  } finally {
    setParseProgress('');
  }
}

function batchSaveCount(items) {
  return (items || []).filter((item) => item.include).length;
}

function renderBatchPreview(batch) {
  state.pendingBatch = batch;
  hideSinglePreview();
  $('batch-panel').hidden = false;
  const count = batchSaveCount(batch.items);
  $('batch-readout').textContent =
    count === 1 ? 'Review 1 paycheck before saving' : `Review ${count} paychecks before saving`;
  $('save-batch').textContent = `Save All (${count} paycheck${count === 1 ? '' : 's'})`;
  $('save-batch').disabled = count === 0;
  const tbody = $('batch-table').querySelector('tbody');
  tbody.innerHTML = batch.items
    .map((item, index) => {
      const paycheck = item.paycheck || {};
      const notes = (item.warnings || []).map((warning) => warning.message).join(' ');
      const disabled = item.status === 'Error' || item.duplicateAdvice ? 'disabled' : '';
      const filename = item.filename || '—';
      return `<tr>
        <td data-label="Include"><input type="checkbox" data-batch-include="${index}" ${item.include ? 'checked' : ''} ${disabled}></td>
        <td class="batch-file" data-label="File" title="${escapeHtml(filename)}">${escapeHtml(filename)}</td>
        <td data-label="Date">${escapeHtml(paycheck.adviceDate || '—')}</td>
        <td data-label="Advice #">${escapeHtml(paycheck.adviceNumber || '—')}</td>
        <td data-label="Gross">${paycheck.grossCents || paycheck.grossCents === 0 ? formatCents(paycheck.grossCents) : '—'}</td>
        <td data-label="Fed Taxable">${paycheck.fedTaxableCents || paycheck.fedTaxableCents === 0 ? formatCents(paycheck.fedTaxableCents) : '—'}</td>
        <td data-label="Fed Withheld">${paycheck.fedWithheldCents || paycheck.fedWithheldCents === 0 ? formatCents(paycheck.fedWithheldCents) : '—'}</td>
        <td data-label="OT Premium">${formatCents(paycheck.displayOtPremiumCents || 0)}</td>
        <td class="batch-status" data-label="Status">${escapeHtml(item.status)}${notes ? `<span class="batch-note">${escapeHtml(notes)}</span>` : ''}</td>
      </tr>`;
    })
    .join('');
  const warnEl = $('batch-warnings');
  const warningNotes = batch.items.flatMap((item) =>
    (item.warnings || []).filter((warning) => item.include && warning.field !== 'Advice #')
  );
  if (warningNotes.length) {
    warnEl.hidden = false;
    warnEl.innerHTML = warningNotes.map((warning) => `<div>${escapeHtml(warning.message)}</div>`).join('');
  } else {
    warnEl.hidden = true;
    warnEl.innerHTML = '';
  }
}

async function refreshBatchPreview(items) {
  const batch = await api('/api/paystubs/batch-preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ year: state.year, items }),
  });
  renderBatchPreview(batch);
}

async function parsePdfBatch(files) {
  showBanner('');
  hideSinglePreview();
  const pdfs = files.filter(isPdfFile);
  if (!pdfs.length) throw new Error('Please choose one or more PDF pay stubs.');
  if (pdfs.length === 1) {
    await parsePdf(pdfs[0]);
    return;
  }
  const items = [];
  try {
    for (let i = 0; i < pdfs.length; i += 1) {
      setParseProgress(`Parsing ${i + 1} of ${pdfs.length}…`);
      const file = pdfs[i];
      try {
        const result = await parseOnePdf(file);
        items.push({
          filename: file.name,
          parsed: result.parsed,
          paycheck: result.paycheck,
          year: result.year,
        });
      } catch (err) {
        items.push({ filename: file.name, error: err.message, include: false });
      }
    }
    setParseProgress(`Checking ${items.length} pay stubs…`);
    await refreshBatchPreview(items);
    announce(`Parsed ${pdfs.length} pay stubs`);
  } finally {
    setParseProgress('');
  }
}

async function saveBatch() {
  if (!state.pendingBatch) return;
  const selected = state.pendingBatch.items.filter((item) => item.include && item.paycheck);
  if (!selected.length) return;
  try {
    let saveYear = state.year;
    for (const item of selected) {
      const paycheck = item.paycheck;
      saveYear = Number(paycheck.year || saveYear);
      await api(`/api/years/${saveYear}/paychecks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...paycheck,
          savedCents: paycheck.savedCents || (item.preview && item.preview.recommendedSetAsideCents) || 0,
        }),
      });
    }
    hideBatchPreview();
    announce(`Saved ${selected.length} paychecks`);
    if (saveYear !== state.year) {
      state.year = saveYear;
      await api('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selectedYear: saveYear }),
      });
    }
    await refresh();
  } catch (err) {
    showBanner(err.message);
  }
}

async function savePaycheck(event) {
  event.preventDefault();
  if (!state.pendingPaycheck) return;
  try {
    const payload = {
      ...state.pendingPaycheck,
      savedCents: parseMoneyToCents($('saved-amount').value),
    };
    const saveYear = Number(payload.year || state.year);
    await api(`/api/years/${saveYear}/paychecks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    state.pendingPaycheck = null;
    $('preview-panel').hidden = true;
    $('manual-form').reset();
    announce('Paycheck saved');
    if (saveYear !== state.year) {
      state.year = saveYear;
      await api('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selectedYear: saveYear }),
      });
    }
    await refresh();
  } catch (err) {
    showBanner(err.message);
  }
}

function openSettings() {
  const year = state.current.yearSettings;
  $('set-rate').value = formatRate(year.estimatedRate).replace('%', '');
  $('set-estimated-deduction').value = centsInput(year.estimatedDeductionCents);
  $('set-prior-tax').value = centsInput(year.priorYearTaxCents);
  $('set-prior-agi').checked = Boolean(year.priorYearAgiOver150k);
  $('set-periods').value = String(year.payPeriodsPerYear);
  $('set-remaining').value =
    year.remainingTaxableOverrideCents === null || year.remainingTaxableOverrideCents === undefined
      ? ''
      : centsInput(year.remainingTaxableOverrideCents);
  $('set-sales-table').value = centsInput(year.salesTaxTableCents);
  $('set-pfml').value = formatRate(year.waPfmlRate).replace('%', '');
  document.querySelectorAll('input[name="textSize"]').forEach((el) => {
    el.checked = el.value === state.textSize;
  });
  $('settings-dialog').showModal();
}

async function saveSettings(event) {
  if (event.submitter && event.submitter.value === 'cancel') return;
  event.preventDefault();
  try {
    const textSize = (document.querySelector('input[name="textSize"]:checked') || {}).value || 'large';
    await api(`/api/years/${state.year}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        estimatedRate: $('set-rate').value,
        estimatedDeduction: $('set-estimated-deduction').value,
        priorYearTax: $('set-prior-tax').value || '0',
        priorYearAgiOver150k: $('set-prior-agi').checked,
        payPeriodsPerYear: Number($('set-periods').value || '26'),
        remainingTaxableOverride: $('set-remaining').value === '' ? null : $('set-remaining').value,
        salesTaxTable: $('set-sales-table').value,
        waPfmlRate: $('set-pfml').value,
      }),
    });
    await api('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ textSize, selectedYear: state.year, viewMode: state.mode }),
    });
    applyTextSize(textSize);
    $('settings-dialog').close();
    await refresh();
  } catch (err) {
    showBanner(err.message);
  }
}

function openEdit(title, fields, onSave) {
  $('edit-title').textContent = title;
  $('edit-fields').innerHTML = fields
    .map((f) => {
      if (f.type === 'select') {
        const options = (f.options || [])
          .map(
            (opt) =>
              `<option value="${escapeHtml(opt.value)}"${opt.value === f.value ? ' selected' : ''}>${escapeHtml(opt.label)}</option>`
          )
          .join('');
        return `<div class="field"><label for="edit-${f.name}">${escapeHtml(f.label)}</label>
          <select id="edit-${f.name}" name="${escapeHtml(f.name)}">${options}</select></div>`;
      }
      return `<div class="field"><label for="edit-${f.name}">${escapeHtml(f.label)}</label>
        <input id="edit-${f.name}" name="${escapeHtml(f.name)}" type="${f.type || 'text'}" value="${escapeHtml(f.value || '')}"></div>`;
    })
    .join('');
  const dialog = $('edit-dialog');
  const form = $('edit-form');
  const handler = async (event) => {
    form.removeEventListener('submit', handler);
    if (event.submitter && event.submitter.value === 'cancel') return;
    event.preventDefault();
    const data = {};
    for (const f of fields) data[f.name] = $(`edit-${f.name}`).value;
    try {
      await onSave(data);
      dialog.close();
      await refresh();
    } catch (err) {
      showBanner(err.message);
    }
  };
  form.addEventListener('submit', handler);
  dialog.showModal();
}

function bind() {
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => setView(tab.dataset.view));
  });
  $('log-other-link').addEventListener('click', (event) => {
    event.preventDefault();
    setView('deductions');
  });
  $('year-select').addEventListener('change', async () => {
    state.year = Number($('year-select').value);
    await api('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selectedYear: state.year }),
    });
    await refresh();
  });
  $('add-year-btn').addEventListener('click', async () => {
    const year = window.prompt('Add tax year', String(state.year + 1));
    if (!year) return;
    await api('/api/years', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ year: Number(year) }),
    });
    await refresh();
  });
  $('mode-ytd').addEventListener('click', async () => {
    state.mode = 'ytd';
    await api('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ viewMode: 'ytd' }),
    });
    await refresh();
  });
  $('mode-projected').addEventListener('click', async () => {
    state.mode = 'projected';
    await api('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ viewMode: 'projected' }),
    });
    await refresh();
  });
  $('settings-btn').addEventListener('click', openSettings);
  $('settings-form').addEventListener('submit', saveSettings);
  $('manual-form').addEventListener('submit', previewManual);
  $('save-form').addEventListener('submit', savePaycheck);
  $('clear-preview').addEventListener('click', () => {
    hideSinglePreview();
  });
  $('save-batch').addEventListener('click', saveBatch);
  $('clear-batch').addEventListener('click', hideBatchPreview);
  $('batch-table').addEventListener('change', async (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.dataset.batchInclude || !state.pendingBatch) return;
    const items = state.pendingBatch.items.map((item, index) => ({
      filename: item.filename,
      parsed: item.parsed,
      paycheck: item.paycheck,
      year: item.year,
      error: item.error,
      include: index === Number(input.dataset.batchInclude) ? input.checked : item.include,
    }));
    try {
      await refreshBatchPreview(items);
    } catch (err) {
      showBanner(err.message);
    }
  });

  const dropzone = $('dropzone');
  $('pdf-input').addEventListener('change', async (event) => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    try {
      if (files.length) await parsePdfBatch(files);
    } catch (err) {
      showBanner(err.message);
    } finally {
      event.target.value = '';
    }
  });
  ['dragenter', 'dragover'].forEach((name) => {
    dropzone.addEventListener(name, (event) => {
      event.preventDefault();
      dropzone.classList.add('drag');
    });
  });
  ['dragleave', 'drop'].forEach((name) => {
    dropzone.addEventListener(name, (event) => {
      event.preventDefault();
      dropzone.classList.remove('drag');
    });
  });
  dropzone.addEventListener('drop', async (event) => {
    const files = event.dataTransfer.files ? Array.from(event.dataTransfer.files) : [];
    if (files.length) {
      try {
        await parsePdfBatch(files);
      } catch (err) {
        showBanner(err.message);
      }
    }
  });

  $('estimated-deduction-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    await api(`/api/years/${state.year}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ estimatedDeduction: $('estimated-deduction').value }),
    });
    await refresh();
  });
  document.querySelectorAll('input[name="sales-source"]').forEach((el) => {
    el.addEventListener('change', async () => {
      await api(`/api/years/${state.year}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ useSalesTaxTable: $('sales-table').checked }),
      });
      await refresh();
    });
  });
  $('ded-filter').addEventListener('change', () => {
    state.deductionFilter = $('ded-filter').value || 'all';
    renderDeductions();
  });
  $('deduction-filter-form').addEventListener('submit', (event) => {
    event.preventDefault();
  });
  $('deduction-add-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    await api(`/api/years/${state.year}/deductions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: $('ded-date').value,
        category: $('ded-category').value,
        amount: $('ded-amount').value,
        note: $('ded-note').value,
      }),
    });
    event.target.reset();
    await refresh();
  });
  $('other-add-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    await api(`/api/years/${state.year}/other-items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: $('other-date').value,
        type: $('other-type').value,
        amount: $('other-amount').value,
        note: $('other-note').value,
        creditToSavingsBucket: $('other-credit').checked,
      }),
    });
    event.target.reset();
    await refresh();
  });

  document.body.addEventListener('click', async (event) => {
    const t = event.target;
    if (!(t instanceof HTMLElement)) return;
    try {
      if (t.dataset.saveQuarter) {
        const q = t.dataset.saveQuarter;
        await api(`/api/years/${state.year}/quarterly/${q}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amountPaid: document.querySelector(`[data-q-paid="${q}"]`).value,
            datePaid: document.querySelector(`[data-q-date="${q}"]`).value || null,
          }),
        });
        await refresh();
      }
      if (t.dataset.delPaycheck) {
        if (window.confirm('Delete this paycheck?')) {
          await api(`/api/paychecks/${t.dataset.delPaycheck}`, { method: 'DELETE' });
          await refresh();
        }
      }
      if (t.dataset.delDeduction) {
        await api(`/api/deductions/${t.dataset.delDeduction}`, { method: 'DELETE' });
        await refresh();
      }
      if (t.dataset.delOther) {
        await api(`/api/other-items/${t.dataset.delOther}`, { method: 'DELETE' });
        await refresh();
      }
      if (t.dataset.editPaycheck) {
        const row = state.current.paychecks.find((p) => String(p.id) === t.dataset.editPaycheck);
        openEdit(
          'Edit paycheck',
          [
            { name: 'adviceDate', label: 'Date', type: 'date', value: row.adviceDate },
            { name: 'fedTaxable', label: 'Fed Taxable', value: centsInput(row.fedTaxableCents) },
            { name: 'fedWithheld', label: 'Fed Withheld', value: centsInput(row.fedWithheldCents) },
            { name: 'gross', label: 'Gross', value: centsInput(row.grossCents) },
            { name: 'saved', label: 'Saved', value: centsInput(row.savedCents) },
          ],
          (data) =>
            api(`/api/paychecks/${row.id}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ...row,
                adviceDate: data.adviceDate,
                fedTaxableCents: parseMoneyToCents(data.fedTaxable),
                fedWithheldCents: parseMoneyToCents(data.fedWithheld),
                grossCents: parseMoneyToCents(data.gross),
                savedCents: parseMoneyToCents(data.saved),
              }),
            })
        );
      }
      if (t.dataset.editDeduction) {
        const row = state.current.deductions.find((d) => String(d.id) === t.dataset.editDeduction);
        openEdit(
          'Edit deduction',
          [
            { name: 'date', label: 'Date', type: 'date', value: row.date },
            {
              name: 'category',
              label: 'Category',
              type: 'select',
              value: row.category,
              options: [
                { value: 'mortgage_interest', label: 'Mortgage interest' },
                { value: 'property_tax', label: 'Property tax' },
                { value: 'sales_tax', label: 'Sales tax' },
                { value: 'charitable', label: 'Charitable / Tithing' },
                { value: 'other', label: 'Other' },
              ],
            },
            { name: 'amount', label: 'Amount', value: centsInput(row.amountCents) },
            { name: 'note', label: 'Note', value: row.note || '' },
          ],
          (data) =>
            api(`/api/deductions/${row.id}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                date: data.date,
                category: data.category,
                amountCents: parseMoneyToCents(data.amount),
                note: data.note,
              }),
            })
        );
      }
      if (t.dataset.editOther) {
        const row = state.current.otherItems.find((d) => String(d.id) === t.dataset.editOther);
        openEdit(
          'Edit other tax item',
          [
            { name: 'date', label: 'Date', type: 'date', value: row.date },
            { name: 'amount', label: 'Amount', value: centsInput(row.amountCents) },
            { name: 'note', label: 'Note', value: row.note || '' },
          ],
          (data) =>
            api(`/api/other-items/${row.id}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                date: data.date,
                type: row.type,
                amountCents: parseMoneyToCents(data.amount),
                note: data.note,
                creditToSavingsBucket: row.creditToSavingsBucket,
              }),
            })
        );
      }
    } catch (err) {
      showBanner(err.message);
    }
  });

  $('export-json').addEventListener('click', async () => {
    const data = await api('/api/export/json');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `taxes-backup-${state.year}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });
  $('import-json').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    const text = await file.text();
    await api('/api/import/json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: text,
    });
    await refresh();
  });
  $('import-xml').addEventListener('change', async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    const text = await file.text();
    await api(`/api/years/${state.year}/import/spreadsheetml`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/xml' },
      body: text,
    });
    await refresh();
  });
}

document.addEventListener('gesturestart', (event) => event.preventDefault());

bind();
refresh().catch((err) => showBanner(err.message));
