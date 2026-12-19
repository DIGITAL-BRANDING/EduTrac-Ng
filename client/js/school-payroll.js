async function mountPayrollManagement() {
  const root = document.getElementById('pageBody');
  root.innerHTML = '<div class="finance-wrap"><div class="finance-heading"><p>School finance</p><h1>Payroll</h1><span>Set salaries, prepare monthly payroll and record bank payments.</span></div><div id="payrollNotice" hidden></div><div class="finance-fields" id="payrollTabs"><button data-tab="profiles">Salary profiles</button><button class="secondary" data-tab="runs">Payroll runs</button><button class="secondary" data-tab="checkouts">Fee reconciliation</button><button class="secondary" type="button" id="payrollRefresh">Refresh</button></div><div id="payrollBody"></div></div>';
  const body = document.getElementById('payrollBody'), notice = document.getElementById('payrollNotice'), refreshButton = document.getElementById('payrollRefresh');
  let tab = 'profiles', data;
  const cache = {}, requests = {}, errors = {}, messages = {}, writing = new Set();
  const call = (path, payload) => financeCall('/payroll/' + path, payload);
  function notify(message, error = false, section = tab) {
    messages[section] = { message, error };
    if (tab === section) financeNotice(notice, message, error);
  }
  function draw(section) {
    if (tab !== section) return;
    refreshButton.disabled = !cache[section] || writing.has(section);
    const message = messages[section];
    financeNotice(notice, message?.message || '', message?.error || false);
    if (errors[section]) {
      const error = errors[section];
      body.textContent = (section === 'checkouts' ? 'Fee reconciliation' : section === 'runs' ? 'Payroll runs' : 'Salary profiles') + ' could not be loaded. ';
      body.append(financeRetryButton(error, () => { notify(''); refresh(section); }));
      financeNotice(notice, error.message, true);
      return;
    }
    if (!cache[section]) { body.textContent = 'Loading…'; return; }
    data = cache[section];
    if (section === 'profiles') profiles();
    if (section === 'runs') runs();
    if (section === 'checkouts') checkouts();
  }
  async function load(section = tab) {
    if (cache[section] || errors[section]) { draw(section); return; }
    draw(section);
    if (!requests[section]) {
      const request = section === 'checkouts' ? financeCall('/reconciliation') : call('overview', {section});
      requests[section] = request.then(result => { cache[section] = result; })
        .catch(error => { errors[section] = error; })
        .finally(() => { delete requests[section]; });
    }
    await requests[section];
    draw(section);
  }
  async function refresh(section = tab) {
    delete cache[section];
    delete errors[section];
    if (tab === section) await load(section);
  }
  async function action(path, payload, message) {
    const section = tab;
    if (writing.has(section)) return;
    writing.add(section); refreshButton.disabled = true;
    try { await call(path, payload); notify(message, false, section); await refresh(section); }
    catch (error) { notify(error.message, true, section); }
    finally { writing.delete(section); if (tab === section) refreshButton.disabled = !cache[section]; }
  }
  document.querySelectorAll('#payrollTabs button').forEach(button => button.onclick = () => {
    if (!button.dataset.tab || tab === button.dataset.tab) return;
    tab = button.dataset.tab;
    document.querySelectorAll('#payrollTabs button[data-tab]').forEach(b => b.classList.toggle('secondary', b !== button));
    load();
  });
  refreshButton.onclick = () => { if (cache[tab] && !writing.has(tab)) { notify(''); refresh(tab); } };
  function profiles() {
    body.innerHTML = '<h2>Staff salary profiles</h2><section class="finance-card"><p>Choose a staff member and enter the agreed monthly amounts. Use the deductions approved by your payroll office.</p>' +
      '<form id="profileForm"><div class="finance-fields"><label>Staff<select name="staff" required><option value="">Select staff</option>' +
      data.staff.map(s => '<option value="' + financeEscape(s.id) + '">' + financeEscape(s.full_name) + ' · ' + financeEscape(s.role) + '</option>').join('') +
      '</select></label><label>Base salary (₦)<input name="base" type="number" min="0" step="0.01" required></label></div>' +
      '<h2>Allowances</h2><div id="allowances"></div><button type="button" class="secondary" id="addAllowance">Add allowance</button>' +
      '<h2>Deductions</h2><div id="deductions"></div><button type="button" class="secondary" id="addDeduction">Add deduction</button>' +
      '<p id="netPreview" class="finance-muted"></p><p id="profileFeedback" role="status" hidden></p><button type="submit">Save salary profile</button></form></section>' +
      '<h2>Configured staff</h2><section class="finance-card">' +
      (data.profiles.length ? data.profiles.map(p => '<div class="finance-row finance-line"><span>' + financeEscape(data.staff.find(s => s.id === p.staff_id)?.full_name || 'Staff') + '</span><strong>' + financeMoney(p.base_salary) + ' base</strong></div>').join('') : '<p>No salary profiles configured.</p>') + '</section>';
    const form = document.getElementById('profileForm');
    const addRow = (container, item = {}) => {
      const row = document.createElement('div'); row.className = 'finance-component';
      row.innerHTML = '<input aria-label="Item name" placeholder="Item name" required value="' + financeEscape(item.name || '') + '">' +
        '<input aria-label="Amount" type="number" min="0" step="0.01" placeholder="Amount" required value="' + financeEscape(item.amount ?? '') + '">' +
        '<button type="button" class="secondary">Remove</button>';
      row.querySelector('button').onclick = () => { row.remove(); preview(); };
      container.append(row); preview();
    };
    const list = container => Array.from(container.querySelectorAll('.finance-component')).map(row => {
      const inputs = row.querySelectorAll('input'); return {name:inputs[0].value.trim(), amount:Number(inputs[1].value)};
    });
    function preview() {
      const sum = id => list(document.getElementById(id)).reduce((s,x) => s + x.amount, 0);
      document.getElementById('netPreview').textContent = 'Estimated net pay · ' + financeMoney(Number(form.elements.base.value) + sum('allowances') - sum('deductions'));
    }
    document.getElementById('addAllowance').onclick = () => addRow(document.getElementById('allowances'));
    document.getElementById('addDeduction').onclick = () => addRow(document.getElementById('deductions'));
    form.elements.staff.onchange = () => {
      const p = data.profiles.find(x => x.staff_id === form.elements.staff.value);
      form.elements.base.value = p?.base_salary ?? '';
      for (const key of ['allowances','deductions']) {
        const container = document.getElementById(key); container.replaceChildren();
        (p?.[key] || []).forEach(x => addRow(container, x));
      }
      preview();
    };
    form.oninput = preview;
    form.onsubmit = async event => {
      event.preventDefault();
      if (writing.has('profiles')) return;
      writing.add('profiles'); refreshButton.disabled = true;
      const profileData = cache.profiles;
      const button = form.querySelector('[type=submit]'), feedback = document.getElementById('profileFeedback');
      button.disabled = true; feedback.hidden = true;
      try {
        const profile = {staff_id:form.elements.staff.value, base_salary:form.elements.base.value,
          allowances:list(document.getElementById('allowances')), deductions:list(document.getElementById('deductions'))};
        await call('profile', profile);
        // The save succeeded. Update this page's copy without another overview request.
        const index = profileData.profiles.findIndex(p => p.staff_id === profile.staff_id);
        if (index < 0) profileData.profiles.push(profile); else profileData.profiles[index] = profile;
        notify('Salary profile saved.', false, 'profiles');
        if (tab === 'profiles') profiles();
      } catch (error) {
        feedback.textContent = error.message; feedback.className = 'finance-notice finance-error';
        feedback.hidden = false; notify(error.message, true, 'profiles');
      } finally {
        writing.delete('profiles'); button.disabled = false;
        if (tab === 'profiles') refreshButton.disabled = !cache.profiles;
      }
    };
  }
  function runs() {
    const now = new Date(), month = now.getFullYear() + '-' + String(now.getMonth()+1).padStart(2,'0');
    body.innerHTML = '<h2>Monthly payroll</h2><section class="finance-card"><form id="generateRun" class="finance-fields"><label>Payroll month<input type="month" name="period" required value="' + month + '"></label><button>Generate draft</button></form><p>Drafts use the current salary profiles. Review totals before approval.</p></section>' +
      (data.runs.length ? data.runs.map(r => {
        const items = data.items.filter(x => x.run_id === r.id);
        return '<section class="finance-card"><div class="finance-row"><strong>' + financeDate(r.period) + ' · ' + financeEscape(r.state) + '</strong><b>' + financeMoney(items.reduce((s,x)=>s+Number(x.net),0)) + ' net</b></div>' +
          items.map(i => '<div class="finance-row finance-line"><span>' + financeEscape(i.staff_name) + ' · ' + financeMoney(i.net) + (i.paid_at ? ' · Paid' : '') + '</span><span class="finance-fields"><button class="secondary" data-slip="' + i.id + '">Payslip</button>' +
            (r.state === 'approved' && !i.paid_at ? '<button data-pay="' + i.id + '">Record payment</button>' : '') + '</span></div>').join('') +
          (r.state === 'draft' ? '<div class="finance-fields"><button data-approve="' + r.id + '">Approve payroll</button><button class="secondary" data-discard="' + r.id + '">Discard draft</button></div>' : '') + '</section>';
      }).join('') : '<p>No payroll runs yet.</p>');
    document.getElementById('generateRun').onsubmit = e => { e.preventDefault(); action('generate', {period:e.target.elements.period.value}, 'Payroll draft generated.'); };
    body.querySelectorAll('[data-slip]').forEach(b => b.onclick = () => {
      const item = data.items.find(x => x.id === b.dataset.slip), run = data.runs.find(x => x.id === item.run_id);
      financeSlip({...item, period:run.period, run_state:run.state}, data.school || data.school_name);
    });
    body.querySelectorAll('[data-approve]').forEach(b => b.onclick = () => {
      if (confirm('Approve this payroll? The salary snapshot will be available to staff.')) action('approve', {run_id:b.dataset.approve}, 'Payroll approved.');
    });
    body.querySelectorAll('[data-discard]').forEach(b => b.onclick = () => {
      if (confirm('Discard this draft so it can be generated again?')) action('discard', {run_id:b.dataset.discard}, 'Draft discarded.');
    });
    body.querySelectorAll('[data-pay]').forEach(b => b.onclick = () => {
      const reference = prompt('Enter the bank transfer reference after paying this staff member.');
      if (reference?.trim()) action('record', {item_id:b.dataset.pay, reference}, 'Payment recorded.');
    });
  }
  function checkouts() {
    const unallocated = cache.checkouts, result = cache.checkouts;
    body.innerHTML = '<h2>Pending fee checkouts</h2><section class="finance-card"><p>Check a reference with Paystack when a payer closes the checkout before returning.</p>' +
      '<form id="reconcileForm" class="finance-fields"><label>Reference<input name="reference" required placeholder="EDU-…"></label><button>Check payment</button></form></section>' +
      '<section class="finance-card">' + (result.pending.length ? result.pending.map(p => '<div class="finance-row finance-line"><span>' + financeEscape(p.reference) + ' · ' + financeMoney(p.amount_kobo / 100) + '</span><button class="secondary" data-ref="' + financeEscape(p.reference) + '">Check</button></div>').join('') : '<p>No pending checkouts.</p>') + '</section>' +
      '<h2>Unallocated payments</h2><section class="finance-card"><p>Assign the correct period and fee to older payments before students make another checkout.</p>' +
      (unallocated.payments.length ? unallocated.payments.map(p => '<form class="finance-pay" data-payment="' + financeEscape(p.id) + '"><strong>' + financeEscape(p.students?.full_name || 'Student') + ' · ' + financeMoney(p.amount_paid) + '</strong>' +
        '<label>Period<select name="term" required><option value="">Select period</option>' + unallocated.terms.map(t => '<option value="' + financeEscape(t.id) + '"' + (p.term_id === t.id ? ' selected' : '') + '>' + financeEscape(t.name) + '</option>').join('') + '</select></label>' +
        '<label>Fee<select name="fee" required></select></label><button>Allocate</button></form>').join('') : '<p>No unallocated payments.</p>') + '</section>';
    async function check(reference) {
      if (writing.has('checkouts')) return;
      writing.add('checkouts'); refreshButton.disabled = true;
      try {
        const r = await financeCall('/reconcile', {reference});
        notify(r.state === 'paid' ? 'Payment confirmed and recorded.' : 'Payment is still pending.', false, 'checkouts');
        await refresh('checkouts');
      } catch (error) { notify(error.message, true, 'checkouts'); }
      finally { writing.delete('checkouts'); if (tab === 'checkouts') refreshButton.disabled = !cache.checkouts; }
    }
    document.getElementById('reconcileForm').onsubmit = e => { e.preventDefault(); check(e.target.elements.reference.value.trim()); };
    body.querySelectorAll('[data-ref]').forEach(b => b.onclick = () => check(b.dataset.ref));
    body.querySelectorAll('[data-payment]').forEach(form => {
      const payment = unallocated.payments.find(p => p.id === form.dataset.payment);
      const updateFees = () => {
        const term = form.elements.term.value;
        form.elements.fee.innerHTML = '<option value="">Select fee</option>' + unallocated.fees
          .filter(f => term && (!f.term_id || f.term_id === term) && (!payment.fee_type_id || f.id === payment.fee_type_id))
          .map(f => '<option value="' + financeEscape(f.id) + '"' + (payment.fee_type_id === f.id ? ' selected' : '') + '>' + financeEscape(f.name) + '</option>').join('');
      };
      form.elements.term.onchange = updateFees; updateFees();
      form.onsubmit = async e => {
        e.preventDefault();
        if (writing.has('checkouts')) return;
        writing.add('checkouts'); refreshButton.disabled = true;
        try {
          await financeCall('/allocate', {payment_id:payment.id, term_id:form.elements.term.value, fee_type_id:form.elements.fee.value});
          notify('Payment allocated.', false, 'checkouts'); await refresh('checkouts');
        } catch (error) { notify(error.message, true, 'checkouts'); }
        finally { writing.delete('checkouts'); if (tab === 'checkouts') refreshButton.disabled = !cache.checkouts; }
      };
    });
  }
  await load();
}

async function mountMyPayslips() {
  const root = document.getElementById('pageBody');
  root.innerHTML = '<div class="finance-wrap"><div class="finance-heading"><p>Staff finance</p><h1>My payslips</h1><span>View and print your approved monthly payslips.</span></div><div id="slipContent">Loading…</div></div>';
  const body = document.getElementById('slipContent');
  try {
    const { items, school_name, school } = await financeCall('/payroll/mine');
    body.innerHTML = items.length ? items.sort((a,b) => b.payroll_runs.period.localeCompare(a.payroll_runs.period)).map(i =>
      '<section class="finance-card"><div class="finance-row"><div><strong>' + financeDate(i.payroll_runs.period) + '</strong><p>Net pay ' + financeMoney(i.net) + ' · ' + (i.paid_at ? 'Paid' : 'Awaiting payment') + '</p></div><button data-slip="' + i.id + '">Print / PDF</button></div></section>').join('') : '<section class="finance-card">No approved payslips are available yet.</section>';
    body.querySelectorAll('[data-slip]').forEach(b => b.onclick = () => financeSlip(items.find(i => i.id === b.dataset.slip), school || school_name));
  } catch (error) {
    body.textContent = error.message + ' ';
    body.append(financeRetryButton(error, () => mountMyPayslips()));
  }
}
