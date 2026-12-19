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

function financeSlip(item, schoolName) {
  const win = window.open('', '_blank');
  if (!win) return;
  const rows = list => (list || []).map(x => '<tr><td>' + financeEscape(x.name) + '</td><td>' + financeMoney(x.amount) + '</td></tr>').join('');
  win.document.write('<!doctype html><html><head><title>Payslip</title><style>body{font:15px system-ui;max-width:720px;margin:40px auto;color:#17251e}table{border-collapse:collapse;width:100%}td,th{padding:10px;border-bottom:1px solid #ddd;text-align:left}button{padding:10px 18px}@media print{button{display:none}body{margin:0}}</style></head><body>' +
    '<h1>' + financeEscape(schoolName || 'School payroll') + '</h1><h2>Staff payslip</h2><p>' + financeEscape(item.staff_name) + ' · ' + financeEscape(item.staff_role) + '</p><p>Period ' + financeDate(item.payroll_runs?.period || item.period) + '</p>' +
    '<table><tr><th>Item</th><th>Amount</th></tr><tr><td>Base salary</td><td>' + financeMoney(item.base_salary) + '</td></tr>' + rows(item.allowances) +
    '<tr><th>Gross pay</th><th>' + financeMoney(item.gross) + '</th></tr>' + rows(item.deductions) +
    '<tr><th>Total deductions</th><th>' + financeMoney(item.deduction_total) + '</th></tr><tr><th>Net pay</th><th>' + financeMoney(item.net) + '</th></tr></table>' +
    '<p>' + (item.paid_at ? 'Paid ' + financeDate(item.paid_at) + ' · ' + financeEscape(item.payment_reference) : 'Payment not yet recorded') + '</p><button onclick="window.print()">Print / save as PDF</button></body></html>');
  win.document.close();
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
