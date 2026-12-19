// Shared fee and payroll screens.
const financeEscape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const financeMoney = value => new Intl.NumberFormat('en-NG', { style:'currency', currency:'NGN', maximumFractionDigits:2 }).format(Number(value || 0));
const financeDate = value => value ? new Date(value).toLocaleDateString('en-NG', { day:'numeric', month:'short', year:'numeric' }) : '—';
async function financeCall(path, body = {}, student = false) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    return await (student
      ? publicApiRequest('/api/finance' + path, body)
      : apiRequest('/api/finance' + path, { body, signal:controller.signal }));
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('The finance service took too long to respond. Please check the saved profile before retrying.');
    if (error.status === 429) {
      const retryAfter = error.retryAfter;
      const seconds = retryAfter && /^\d+$/.test(retryAfter)
        ? Number(retryAfter) : retryAfter ? Math.ceil((Date.parse(retryAfter) - Date.now()) / 1000) : 0;
      const message = Number.isFinite(seconds) && seconds > 0
        ? 'Please wait about ' + seconds + ' seconds before trying again.'
        : 'Please wait a moment before trying again.';
      const busy = new Error('The finance service is receiving too many requests. ' +
        (Number.isFinite(seconds) && seconds > 0 ? message : 'Please wait 30 seconds before trying again.'));
      busy.status = 429;
      busy.retryAt = Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 30) * 1000;
      throw busy;
    }
    if (error.status === 404 || error.message === 'Route not found') {
      throw new Error('The finance service could not find this operation. Check the current Railway deployment.');
    }
    if ([502, 503, 504].includes(error.status) || error instanceof TypeError) {
      throw new Error('The finance service is temporarily unavailable. Please try again.');
    }
    throw error;
  } finally { clearTimeout(timeout); }
}
function financeRetryButton(error, onRetry) {
  const button = document.createElement('button');
  button.type = 'button'; button.textContent = 'Retry';
  const until = error.retryAt || 0;
  const update = () => {
    const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    button.disabled = seconds > 0;
    button.textContent = seconds ? 'Retry in ' + seconds + 's' : 'Retry';
    if (seconds && button.isConnected) setTimeout(update, 1000);
  };
  button.onclick = onRetry;
  setTimeout(update, 0);
  return button;
}
function financeNotice(el, message, error = false) {
  el.textContent = message;
  el.className = 'finance-notice' + (error ? ' finance-error' : '');
  el.hidden = !message;
}
async function mountFinanceFees({ kind, portalToken, studentSession }) {
  const root = document.getElementById('pageBody');
  const params = new URLSearchParams(location.search);
  const isStudent = kind === 'student';
  if (isStudent && !portalToken) {
    root.textContent = 'Please sign in again to view and pay fees.';
    return;
  }
  root.innerHTML = '<div class="finance-wrap"><div class="finance-heading"><p>School finance</p><h1>Fees & payments</h1><span>View balances, make a payment and review receipts.</span></div>' +
    '<div id="financeNotice" hidden></div><div id="financeFilters" class="finance-filters"></div><div id="financeContent">Loading fees…</div></div>';
  const notice = document.getElementById('financeNotice'), filters = document.getElementById('financeFilters'), content = document.getElementById('financeContent');
  let child = params.get('student') || '', term = '';
  const call = (path, body = {}) => financeCall(path, { ...body, ...(isStudent ? {portal_token:portalToken} : {student_id:child}) }, isStudent);
  try {
    if (!isStudent) {
      const { children } = await financeCall('/children');
      if (!children.length) { content.textContent = 'No students are linked to this parent account.'; return; }
      if (!children.some(c => c.id === child)) child = children[0].id;
      filters.innerHTML = '<label>Child<select id="financeChild">' + children.map(c => '<option value="' + financeEscape(c.id) + '"' + (c.id === child ? ' selected' : '') + '>' + financeEscape(c.full_name) + '</option>').join('') + '</select></label>';
      document.getElementById('financeChild').onchange = e => { child = e.target.value; term = ''; load(); };
    }
    if (params.get('payment_ref')) {
      try {
        const result = await call('/verify', { reference: params.get('payment_ref') });
        financeNotice(notice, result.state === 'paid' ? 'Payment confirmed. Your balance has been updated.' : 'Payment is still pending. Use Check payment to try again.');
      } catch (error) { financeNotice(notice, error.message, true); }
    }
    await load();
  } catch (error) { content.textContent = 'Fees could not be loaded.'; financeNotice(notice, error.message, true); }

  async function load() {
    content.textContent = 'Loading fees…';
    try {
      let data, cached = false;
      const cacheName = 'finance_fees_' + (term || 'current');
      if (isStudent && !navigator.onLine) {
        data = loadStudentCache(studentSession, cacheName); cached = true;
      } else {
        try {
          data = await call('/fees', term ? {term_id:term} : {});
          if (isStudent) saveStudentCache(studentSession, cacheName, data);
        } catch (error) {
          if (isStudent) { data = loadStudentCache(studentSession, cacheName); cached = Boolean(data); }
          if (!data) throw error;
        }
      }
      if (!data) { content.textContent = 'Connect to the internet to load your fee statement for the first time.'; return; }
      if (cached) financeNotice(notice, 'Showing the last saved statement. Connect to make a payment.');
      term = data.term.id;
      let period = document.getElementById('financePeriod');
      if (!period) {
        const label = document.createElement('label');
        label.innerHTML = 'Academic period<select id="financePeriod"></select>';
        filters.append(label); period = label.querySelector('select');
        period.onchange = e => { term = e.target.value; load(); };
      }
      period.innerHTML = data.terms.map(t => '<option value="' + financeEscape(t.id) + '"' + (t.id === term ? ' selected' : '') + '>' + financeEscape(t.name) + '</option>').join('');
      const total = data.fees.reduce((s,f) => s + f.amount, 0);
      const balance = data.fees.reduce((s,f) => s + f.balance, 0);
      content.innerHTML = '<div class="finance-stats"><div><small>Student</small><strong>' + financeEscape(data.student.name) + '</strong></div><div><small>Expected</small><strong>' + financeMoney(total) + '</strong></div><div><small>Outstanding</small><strong>' + financeMoney(balance) + '</strong></div></div>' +
        '<h2>Fee breakdown</h2>' + (data.fees.length ? data.fees.map(f => '<section class="finance-card"><div class="finance-row"><div><strong>' + financeEscape(f.name) + '</strong><p>' + financeMoney(f.amount) + ' total · ' + financeMoney(f.paid) + ' paid</p></div><b>' + (f.balance ? financeMoney(f.balance) + ' due' : 'Paid') + '</b></div>' +
          (f.balance && !cached && !data.unallocated?.length ? '<form class="finance-pay" data-fee="' + financeEscape(f.id) + '"><label>Amount (₦)<input name="amount" type="number" min="0.01" step="0.01" max="' + f.balance + '" value="' + f.balance + '" required></label><label>Payer email<input name="email" type="email" autocomplete="email" required></label><button type="submit">Pay with Paystack</button></form>' : '') + '</section>').join('') : '<p>No fees are assigned for this period.</p>') +
        (data.unallocated?.length ? '<div class="finance-notice">Some previous payments have no fee or period assigned. Contact the school office to allocate them before paying again.</div>' : '') +
        '<h2>Payment history</h2><section class="finance-card">' + (data.payments.length ? data.payments.map(p => '<div class="finance-row finance-line"><span>' + financeEscape(p.payment_method) + ' · ' + financeDate(p.paid_at) + '</span><span class="finance-fields"><strong>' + financeMoney(p.amount_paid) + '</strong><button class="secondary" data-receipt="' + financeEscape(p.id) + '">Receipt</button></span></div>').join('') : '<p>No payments recorded for this period.</p>') + '</section>';
      content.querySelectorAll('[data-receipt]').forEach(button => button.onclick = () => {
        const payment = data.payments.find(p => p.id === button.dataset.receipt);
        financeReceipt(payment, data.student.name, data.fees.find(f => f.id === payment.fee_type_id)?.name, data.term.name);
      });
      if (params.get('payment_ref')) {
        const retry = document.createElement('button');
        retry.textContent = 'Check payment';
        retry.onclick = async () => {
          try {
            const result = await call('/verify', {reference:params.get('payment_ref')});
            financeNotice(notice, result.state === 'paid' ? 'Payment confirmed.' : 'Payment is still pending.');
            if (result.state === 'paid') { history.replaceState(null, '', location.pathname); await load(); }
          } catch (error) { financeNotice(notice, error.message, true); }
        };
        content.prepend(retry);
      }
      content.querySelectorAll('.finance-pay').forEach(form => form.onsubmit = async event => {
        event.preventDefault();
        const button = form.querySelector('button'); button.disabled = true;
        try {
          const fields = new FormData(form);
          const checkout = await call('/checkout', {term_id:term, fee_type_id:form.dataset.fee, amount:fields.get('amount'), email:fields.get('email')});
          location.assign(checkout.authorization_url);
        } catch (error) { financeNotice(notice, error.message, true); button.disabled = false; }
      });
    } catch (error) { content.textContent = 'Fees could not be loaded.'; financeNotice(notice, error.message, true); }
  }
}

function financeSlip(item, schoolDetails) {
  const win = window.open('', '_blank');
  if (!win) { alert('Please allow pop-ups to open the payslip.'); return; }
  const school = typeof schoolDetails === 'string' ? { name: schoolDetails } : (schoolDetails || {});
  const name = school.name || 'School payroll';
  const escape = financeEscape;
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => word[0] || '').join('').toUpperCase();
  const address = [school.address, school.lga, school.state].filter(Boolean).join(', ');
  const contacts = [address, school.email, school.phone].filter(Boolean);
  const period = item.payroll_runs?.period || item.period;
  const date = period ? new Date(period + (String(period).length === 10 ? 'T00:00:00' : '')) : null;
  const month = date && !Number.isNaN(date.getTime())
    ? date.toLocaleDateString('en-NG', { month: 'long', year: 'numeric' }) : '—';
  const state = item.run_state || item.payroll_runs?.state;
  const status = item.paid_at ? 'Paid' : state === 'draft' ? 'Draft' : state === 'approved' || state === 'paid' ? 'Awaiting payment' : 'Payment not recorded';
  const role = String(item.staff_role || '—').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  const rows = list => (Array.isArray(list) ? list : []).map(x =>
    `<tr><td>${escape(x.name)}</td><td class="amount">${financeMoney(x.amount)}</td></tr>`).join('');
  const contactHtml = contacts.map(value => `<div>${escape(value)}</div>`).join('');
  win.document.write(`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>Payslip - ${escape(item.staff_name)} - ${escape(month)}</title>
    <style>
      *{box-sizing:border-box}body{margin:0;background:#edf2ef;color:#172b25;font:14px/1.45 Arial,Helvetica,sans-serif}
      .toolbar{max-width:850px;margin:18px auto;display:flex;justify-content:flex-end;padding:0 16px}
      button{border:0;border-radius:8px;background:#146747;color:white;padding:11px 17px;font:700 14px Arial,sans-serif;cursor:pointer}
      button:disabled{opacity:.6;cursor:wait}
      .sheet{max-width:820px;margin:0 auto 32px;background:#fff;border:1px solid #d7e2dc;border-top:6px solid #146747;border-radius:12px;padding:34px 40px;box-shadow:0 8px 28px #183d2910}
      .letterhead{display:flex;align-items:center;gap:18px;padding-bottom:20px;border-bottom:2px solid #146747}
      .crest{width:76px;height:76px;flex:0 0 76px;display:grid;place-items:center;border:1px solid #bdd5c7;border-radius:12px;background:#eef7f1;overflow:hidden}
      .crest img{width:100%;height:100%;object-fit:contain;background:#fff;padding:5px}
      .crest img[hidden]{display:none}.initials{font-size:24px;font-weight:700;color:#146747;letter-spacing:.03em}
      .school{min-width:0;overflow-wrap:anywhere}.school h1{margin:0 0 5px;font-size:clamp(20px,3.5vw,28px);line-height:1.15;color:#123d2c}
      .contact{font-size:12px;color:#40554a;line-height:1.5}
      .doc-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin:24px 0 16px}
      .eyebrow{color:#476255;font-size:10px;font-weight:700;letter-spacing:.13em;text-transform:uppercase}
      h2{margin:2px 0 0;font-size:27px;line-height:1.15;color:#173d2d}
      .badge{border:1px solid #bdd5c7;border-radius:20px;padding:5px 12px;font-size:12px;font-weight:700;color:#21583e}
      .badge.draft{color:#784b13;border-color:#e1c798}
      .details{display:grid;grid-template-columns:2fr 1fr 1fr;gap:12px;background:#f3f7f4;border:1px solid #d9e5dd;border-radius:9px;padding:14px;margin-bottom:24px}
      .details div{min-width:0;overflow-wrap:anywhere}.details span{display:block;color:#52685b;font-size:11px;margin-bottom:3px}.details strong{font-size:14px}
      table{width:100%;border-collapse:collapse;table-layout:fixed}
      th,td{padding:9px 10px;text-align:left;vertical-align:top;overflow-wrap:anywhere}
      thead th:last-child,.total th:last-child,td.amount{text-align:right;width:34%;font-variant-numeric:tabular-nums}
      thead th{background:#eaf3ed;border-top:1px solid #bfd4c6;border-bottom:1px solid #bfd4c6;color:#214d35;font-size:12px}
      tbody td{border-bottom:1px solid #e2eae4}
      .group th{padding-top:16px;color:#315a40;font-size:11px;text-transform:uppercase;letter-spacing:.09em;border-bottom:1px solid #cbdacf}
      .total th{border-bottom:1px solid #cbdacf;font-size:14px}
      .net{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-top:20px;padding:15px 16px;border:2px solid #146747;border-radius:9px;background:#eef7f1;color:#123d2c}
      .net strong{font-size:clamp(20px,3vw,26px);overflow-wrap:anywhere;text-align:right;font-variant-numeric:tabular-nums}
      .payment{margin:16px 0;color:#40554a;font-size:12px;overflow-wrap:anywhere}
      footer{border-top:1px solid #cbdacf;margin-top:23px;padding-top:12px;display:flex;justify-content:space-between;align-items:end;gap:15px;color:#52685b;font-size:11px}
      .sign{min-width:145px;text-align:center;border-top:1px solid #8b9e91;padding-top:5px}
      tr,.net,.letterhead,.details,footer{break-inside:avoid}
      @media(max-width:600px){.sheet{margin:0 10px 20px;padding:20px 16px}.crest{width:55px;height:55px;flex-basis:55px}.letterhead{gap:10px}.details{grid-template-columns:1fr 1fr}.details div:first-child{grid-column:1/-1}footer{flex-wrap:wrap}}
      @page{size:A4;margin:15mm}
      @media print{body{background:#fff;font-size:11pt;-webkit-print-color-adjust:exact;print-color-adjust:exact}.toolbar{display:none}.sheet{max-width:none;margin:0;padding:0;border:0;border-top:4px solid #146747;border-radius:0;box-shadow:none}.letterhead{padding-top:15px}thead{display:table-header-group}}
    </style></head><body>
    <div class="toolbar"><button id="printSlip" type="button">Print / save as PDF</button></div>
    <main class="sheet">
      <header class="letterhead">
        <div class="crest"><span class="initials" id="crestFallback">${escape(initials)}</span><img id="schoolCrest" alt="School logo" hidden></div>
        <div class="school"><h1>${escape(name)}</h1><div class="contact">${contactHtml}</div></div>
      </header>
      <div class="doc-head"><div><div class="eyebrow">Staff payroll</div><h2>Monthly payslip</h2></div>
        <span class="badge ${state === 'draft' && !item.paid_at ? 'draft' : ''}">${escape(status)}</span></div>
      <section class="details">
        <div><span>Staff member</span><strong>${escape(item.staff_name || '—')}</strong></div>
        <div><span>Designation</span><strong>${escape(role)}</strong></div>
        <div><span>Pay period</span><strong>${escape(month)}</strong></div>
      </section>
      <table aria-label="Salary breakdown">
        <thead><tr><th scope="col">Description</th><th scope="col">Amount (NGN)</th></tr></thead>
        <tbody>
          <tr class="group"><th colspan="2" scope="rowgroup">Earnings</th></tr>
          <tr><td>Base salary</td><td class="amount">${financeMoney(item.base_salary)}</td></tr>
          ${rows(item.allowances)}
          <tr class="total"><th>Gross pay</th><th>${financeMoney(item.gross)}</th></tr>
          <tr class="group"><th colspan="2" scope="rowgroup">Deductions</th></tr>
          ${rows(item.deductions) || '<tr><td>No deductions recorded</td><td class="amount">—</td></tr>'}
          <tr class="total"><th>Total deductions</th><th>${financeMoney(item.deduction_total)}</th></tr>
        </tbody>
      </table>
      <div class="net"><div><div class="eyebrow">Take-home salary</div><b>Net pay</b></div><strong>${financeMoney(item.net)}</strong></div>
      <div class="payment">${item.paid_at ? 'Payment recorded: ' + escape(financeDate(item.paid_at)) : 'Payment has not been recorded.'}
        ${item.paid_at && item.payment_reference ? '<br>Payment reference: ' + escape(item.payment_reference) : ''}</div>
      <footer><div>System-generated payslip${item.id ? '<br>Reference: ' + escape(item.id) : ''}</div>
        <div class="sign">Authorized payroll officer</div></footer>
    </main></body></html>`);
  win.document.close();
  const printButton = win.document.getElementById('printSlip');
  printButton.onclick = () => win.print();
  if (school.logo_url) {
    const logo = win.document.getElementById('schoolCrest'), fallback = win.document.getElementById('crestFallback');
    printButton.disabled = true;
    const timer = win.setTimeout(() => { logo.removeAttribute('src'); printButton.disabled = false; }, 5000);
    logo.onload = () => { win.clearTimeout(timer); logo.hidden = false; fallback.hidden = true; printButton.disabled = false; };
    logo.onerror = () => { win.clearTimeout(timer); printButton.disabled = false; };
    logo.src = school.logo_url;
  }
}

function financeReceipt(payment, student, fee, term) {
  const win = window.open('', '_blank');
  if (!win) return;
  const rows = [['Student',student],['Fee',fee || 'School fee'],['Period',term],['Amount',financeMoney(payment.amount_paid)],
    ['Method',payment.payment_method],['Date',financeDate(payment.paid_at)],['Reference',payment.reference || payment.id]];
  win.document.write('<!doctype html><html><head><title>Fee receipt</title><style>body{font:15px system-ui;max-width:650px;margin:40px auto}p{border-bottom:1px solid #ddd;padding:10px}button{padding:10px}@media print{button{display:none}body{margin:0}}</style></head><body><h1>School fee receipt</h1>' +
    rows.map(([label,value]) => '<p><strong>' + financeEscape(label) + '</strong> · ' + financeEscape(value) + '</p>').join('') +
    '<button onclick="window.print()">Print / save as PDF</button></body></html>');
  win.document.close();
}
