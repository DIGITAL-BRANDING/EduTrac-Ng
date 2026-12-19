import express from 'express';
import crypto from 'node:crypto';
import supabase from '../supabaseClient.js';

const router = express.Router();
const financeRoles = new Set(['admin', 'accountant', 'bursary']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new RequestError(status, message); };
const id = value => typeof value === 'string' && uuid.test(value) ? value : fail(400, 'Invalid record identifier.');
const read = async query => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
const handle = fn => async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try { res.json(await fn(req)); }
  catch (error) {
    if (error instanceof RequestError) return res.status(error.status).json({ error: error.message });
    console.error('[school finance]', error?.code || error?.name || 'DATABASE_ERROR');
    res.status(500).json({ error: 'The finance request could not be completed. Please try again.' });
  }
};
async function account(req) {
  const token = /^Bearer (.+)$/i.exec(req.headers.authorization || '')?.[1];
  if (!token) fail(401, 'Please sign in again.');
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user) fail(401, 'Please sign in again.');
  const user = await read(supabase.from('users').select('id,school_id,full_name,role,is_active').eq('id', data.user.id).maybeSingle());
  if (!user?.school_id || user.is_active === false) fail(403, 'This account is unavailable.');
  return user;
}
async function manager(req) {
  const user = await account(req);
  if (!financeRoles.has(user.role)) fail(403, 'Finance access is required.');
  return user;
}
async function feeActor(req) {
  if (req.body?.portal_token) {
    const token = id(req.body.portal_token);
    const session = await read(supabase.from('student_portal_sessions').select('student_id,school_id').eq('token', token).gt('expires_at', new Date().toISOString()).maybeSingle());
    if (!session) fail(401, 'Student session expired. Please sign in again.');
    const student = await read(supabase.from('students').select('id,school_id,full_name,is_active,can_login').eq('id', session.student_id).eq('school_id', session.school_id).maybeSingle());
    if (!student || student.is_active === false || student.can_login === false) fail(403, 'Student account is unavailable.');
    return { school_id: student.school_id, student_id: student.id, student_name: student.full_name, kind: 'student' };
  }
  const user = await account(req);
  if (user.role !== 'parent') fail(403, 'A parent account is required.');
  const studentId = id(req.body?.student_id);
  const link = await read(supabase.from('parent_students').select('student_id').eq('parent_id', user.id).eq('student_id', studentId).eq('school_id', user.school_id).maybeSingle());
  if (!link) fail(403, 'This student is not linked to your account.');
  const student = await read(supabase.from('students').select('id,full_name').eq('id', studentId).eq('school_id', user.school_id).maybeSingle());
  if (!student) fail(404, 'Student not found.');
  return { school_id: user.school_id, student_id: student.id, student_name: student.full_name, kind: 'parent' };
}
const kobo = n => Math.round(Number(n) * 100);
async function statement(actor, requestedTerm) {
  const terms = await read(supabase.from('terms').select('id,name,is_current,academic_year').eq('school_id', actor.school_id).order('created_at', { ascending: false }));
  const term = requestedTerm ? terms.find(t => t.id === id(requestedTerm)) : terms.find(t => t.is_current);
  if (!term) fail(400, 'No matching academic period is available.');
  const [enrollments, types, payments] = await Promise.all([
    read(supabase.from('enrollments').select('class_id,term_id').eq('school_id', actor.school_id).eq('student_id', actor.student_id)),
    read(supabase.from('fee_types').select('id,name,amount,term_id,class_id').eq('school_id', actor.school_id)),
    read(supabase.from('payments').select('*').eq('school_id', actor.school_id).eq('student_id', actor.student_id).or('term_id.eq.' + term.id + ',term_id.is.null').order('paid_at', { ascending: false })),
  ]);
  const classes = new Set(enrollments.filter(e => !e.term_id || e.term_id === term.id).map(e => e.class_id));
  const completed = payments.filter(p => !p.status || ['paid','success','successful','completed','confirmed','verified','received'].includes(String(p.status).toLowerCase()));
  const unallocated = completed.filter(p => !p.term_id || !p.fee_type_id);
  const allocated = completed.filter(p => p.term_id === term.id && p.fee_type_id)
    .map(({id,fee_type_id,term_id,amount_paid,payment_method,reference,paid_at}) => ({id,fee_type_id,term_id,amount_paid,payment_method,reference,paid_at}));
  const fees = types.filter(f => (!f.term_id || f.term_id === term.id) && (!f.class_id || classes.has(f.class_id))).map(f => {
    const paid = allocated.filter(p => p.fee_type_id === f.id).reduce((sum, p) => sum + kobo(p.amount_paid), 0);
    return { id: f.id, name: f.name, amount: Number(f.amount), paid: paid / 100, balance: Math.max(0, kobo(f.amount) - paid) / 100 };
  });
  return { student: { id: actor.student_id, name: actor.student_name }, term, terms, fees, payments: allocated, unallocated: unallocated.map(p => ({id:p.id})) };
}
function schoolKey(schoolId) {
  let keys;
  try { keys = JSON.parse(process.env.PAYSTACK_SCHOOL_KEYS || '{}'); } catch { fail(503, 'Online payments are not configured.'); }
  const key = keys[schoolId];
  if (typeof key !== 'string' || !key) fail(503, 'Your school has not enabled online payments.');
  const mode = process.env.PAYSTACK_MODE || 'live';
  if (!['live','test'].includes(mode) || !key.startsWith('sk_' + mode + '_')) fail(503, 'Online payments are not configured for this environment.');
  return key;
}
async function paystack(schoolId, path, body) {
  const response = await fetch('https://api.paystack.co' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + schoolKey(schoolId), 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000),
  });
  const result = await response.json();
  if (!response.ok || !result.status) fail(502, 'Paystack could not complete the request.');
  return result.data;
}
async function reconcile(checkout) {
  if (checkout.state === 'paid') return { state: 'paid', reference: checkout.reference };
  const result = await paystack(checkout.school_id, '/transaction/verify/' + encodeURIComponent(checkout.reference));
  if (result.status !== 'success') return { state: 'pending', reference: checkout.reference };
  if (result.reference !== checkout.reference || result.currency !== 'NGN' || result.domain !== (process.env.PAYSTACK_MODE || 'live') || Number(result.amount) !== Number(checkout.amount_kobo)) {
    fail(409, 'Payment details need review by the school office.');
  }
  return read(supabase.rpc('complete_fee_checkout', { p_reference: checkout.reference, p_amount_kobo: checkout.amount_kobo, p_paid_at: result.paid_at || null }));
}
// Recheck unfinished checkouts even when the payer closes the browser.
export function startFeeReconciliation() {
  let running = false;
  const sweep = async () => {
    if (running) return;
    running = true;
    try {
      const now = new Date();
      const pending = await read(supabase.from('fee_checkout_sessions').select('*')
        .eq('state', 'pending').lte('next_check_at', now.toISOString())
        .gte('created_at', new Date(now.getTime() - 7 * 86400000).toISOString())
        .order('next_check_at').limit(25));
      for (const checkout of pending) {
        try { await reconcile(checkout); } catch { /* Retry later or review in the finance portal. */ }
        const attempts = Number(checkout.check_attempts || 0) + 1;
        const delay = Math.min(6 * 60, 5 * Math.pow(2, Math.min(attempts - 1, 7)));
        await read(supabase.from('fee_checkout_sessions').update({
          check_attempts: attempts, next_check_at: new Date(Date.now() + delay * 60000).toISOString(),
        }).eq('reference', checkout.reference).eq('state', 'pending'));
      }
    } catch (error) {
      console.error('[fee reconciliation]', error?.code || error?.name || 'UNAVAILABLE');
    } finally { running = false; }
  };
  setTimeout(sweep, 30000).unref();
  setInterval(sweep, 5 * 60000).unref();
}
router.post('/children', handle(async req => {
  const user = await account(req);
  if (user.role !== 'parent') fail(403, 'A parent account is required.');
  const links = await read(supabase.from('parent_students').select('student_id').eq('parent_id', user.id).eq('school_id', user.school_id));
  if (!links.length) return { children: [] };
  const children = await read(supabase.from('students').select('id,full_name').eq('school_id', user.school_id).in('id', links.map(l => l.student_id)).order('full_name'));
  return { children };
}));
router.post('/fees', handle(async req => statement(await feeActor(req), req.body?.term_id)));
router.post('/checkout', handle(async req => {
  const actor = await feeActor(req);
  const data = await statement(actor, req.body?.term_id);
  if (data.unallocated.length) fail(409, 'The school office must allocate earlier payments before a new checkout.');
  const fee = data.fees.find(f => f.id === id(req.body?.fee_type_id));
  if (!fee || fee.balance <= 0) fail(400, 'This fee has no outstanding balance.');
  const amount = req.body?.amount == null ? kobo(fee.balance) : kobo(req.body.amount);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > kobo(fee.balance)) fail(400, 'Enter an amount within the outstanding balance.');
  const email = String(req.body?.email || '').trim().slice(0, 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Enter a valid payer email.');
  schoolKey(actor.school_id);
  const reference = 'EDU-' + crypto.randomUUID();
  const reservation = await read(supabase.rpc('reserve_fee_checkout', {
    p_reference: reference, p_school_id: actor.school_id, p_student_id: actor.student_id,
    p_fee_type_id: fee.id, p_term_id: data.term.id, p_amount_kobo: amount, p_email: email,
  }));
  if (reservation.reason === 'balance') fail(409, 'The fee balance has changed. Refresh the statement before paying.');
  if (!reservation.ok) {
    if (reservation.authorization_url && Number(reservation.amount_kobo) === amount && reservation.payer_email === email) {
      return { authorization_url: reservation.authorization_url, reference: reservation.reference };
    }
    fail(409, 'A checkout for this fee is already pending. Contact the school office if you need to change it.');
  }
  const publicUrl = (process.env.CLIENT_PUBLIC_URL || 'https://edutrac.k-tech.com.ng').replace(/\/$/, '');
  const callback = publicUrl + '/portals/' + actor.kind + '/fees.html?payment_ref=' + encodeURIComponent(reference)
    + (actor.kind === 'parent' ? '&student=' + encodeURIComponent(actor.student_id) : '');
  const checkout = await paystack(actor.school_id, '/transaction/initialize', { email, amount, currency: 'NGN', reference, callback_url: callback });
  await read(supabase.from('fee_checkout_sessions').update({authorization_url:checkout.authorization_url}).eq('reference', reference));
  return { authorization_url: checkout.authorization_url, reference };
}));
router.post('/verify', handle(async req => {
  const actor = await feeActor(req);
  const reference = String(req.body?.reference || '').slice(0, 80);
  const checkout = await read(supabase.from('fee_checkout_sessions').select('*').eq('reference', reference).eq('school_id', actor.school_id).eq('student_id', actor.student_id).maybeSingle());
  if (!checkout) fail(404, 'Checkout not found for this student.');
  return reconcile(checkout);
}));
router.post('/reconcile', handle(async req => {
  const user = await manager(req);
  const reference = String(req.body?.reference || '').slice(0, 80);
  const checkout = await read(supabase.from('fee_checkout_sessions').select('*').eq('reference', reference).eq('school_id', user.school_id).maybeSingle());
  if (!checkout) fail(404, 'Checkout not found.');
  return reconcile(checkout);
}));
async function pendingCheckouts(user) {
  const pending = await read(supabase.from('fee_checkout_sessions').select('reference,student_id,amount_kobo,created_at').eq('school_id', user.school_id).eq('state', 'pending').order('created_at', { ascending: false }).limit(100));
  return { pending };
}
async function unallocatedPayments(user) {
  const [payments, terms, fees] = await Promise.all([
    read(supabase.from('payments').select('id,student_id,term_id,fee_type_id,amount_paid,paid_at,students(full_name)').eq('school_id', user.school_id).or('term_id.is.null,fee_type_id.is.null').order('paid_at', {ascending:false}).limit(100)),
    read(supabase.from('terms').select('id,name').eq('school_id', user.school_id).order('created_at', {ascending:false})),
    read(supabase.from('fee_types').select('id,name,term_id').eq('school_id', user.school_id).order('name')),
  ]);
  return { payments, terms, fees };
}
router.post('/pending', handle(async req => pendingCheckouts(await manager(req))));
router.post('/unallocated', handle(async req => unallocatedPayments(await manager(req))));
router.post('/reconciliation', handle(async req => {
  const user = await manager(req);
  const [pending, unallocated] = await Promise.all([pendingCheckouts(user), unallocatedPayments(user)]);
  return { ...pending, ...unallocated };
}));
router.post('/allocate', handle(async req => {
  const user = await manager(req), paymentId = id(req.body?.payment_id), termId = id(req.body?.term_id), feeId = id(req.body?.fee_type_id);
  const [payment, term, fee] = await Promise.all([
    read(supabase.from('payments').select('id,term_id,fee_type_id').eq('id', paymentId).eq('school_id', user.school_id).maybeSingle()),
    read(supabase.from('terms').select('id').eq('id', termId).eq('school_id', user.school_id).maybeSingle()),
    read(supabase.from('fee_types').select('id,term_id').eq('id', feeId).eq('school_id', user.school_id).maybeSingle()),
  ]);
  if (!payment || !term || !fee || (fee.term_id && fee.term_id !== termId)) fail(400, 'Select a matching payment, period and fee.');
  if ((payment.term_id && payment.term_id !== termId) || (payment.fee_type_id && payment.fee_type_id !== feeId) || (payment.term_id && payment.fee_type_id)) fail(409, 'This payment already has an allocation.');
  await read(supabase.from('payments').update({term_id:termId, fee_type_id:feeId}).eq('id', paymentId).eq('school_id', user.school_id));
  return { ok: true };
}));
function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 999999999999) fail(400, 'Enter a valid nonnegative amount.');
  return Math.round(n * 100) / 100;
}
function components(value) {
  if (!Array.isArray(value) || value.length > 30) fail(400, 'Invalid salary items.');
  return value.map(item => {
    const name = String(item?.name || '').trim().slice(0, 80);
    if (!name) fail(400, 'Each salary item needs a name.');
    return { name, amount: money(item.amount) };
  });
}
router.post('/payroll/overview', handle(async req => {
  const user = await manager(req);
  const section = req.body?.section;
  if (section === 'profiles') {
    const [staff, profiles] = await Promise.all([
      read(supabase.from('users').select('id,full_name,role,is_active').eq('school_id', user.school_id).order('full_name')),
      read(supabase.from('payroll_profiles').select('*').eq('school_id', user.school_id)),
    ]);
    return { staff: staff.filter(s => s.is_active !== false && !['parent','student','saas_owner'].includes(s.role)), profiles };
  }
  if (section === 'runs') {
    const [runs, items, school] = await Promise.all([
      read(supabase.from('payroll_runs').select('*').eq('school_id', user.school_id).order('period', { ascending: false })),
      read(supabase.from('payroll_items').select('*').eq('school_id', user.school_id)),
      read(supabase.from('schools').select('name,logo_url,address,lga,state,phone,email,payroll_adjustment_templates').eq('id', user.school_id).maybeSingle()),
    ]);
    return { school_name: school?.name, school, runs, items };
  }
  const [staff, profiles, runs, items, school] = await Promise.all([
    read(supabase.from('users').select('id,full_name,role,is_active').eq('school_id', user.school_id).order('full_name')),
    read(supabase.from('payroll_profiles').select('*').eq('school_id', user.school_id)),
    read(supabase.from('payroll_runs').select('*').eq('school_id', user.school_id).order('period', { ascending: false })),
    read(supabase.from('payroll_items').select('*').eq('school_id', user.school_id)),
    read(supabase.from('schools').select('name,logo_url,address,lga,state,phone,email,payroll_adjustment_templates').eq('id', user.school_id).maybeSingle()),
  ]);
  return { school_name: school?.name, school, staff: staff.filter(s => s.is_active !== false && !['parent','student','saas_owner'].includes(s.role)), profiles, runs, items };
}));
router.post('/payroll/profile', handle(async req => {
  const user = await manager(req), staffId = id(req.body?.staff_id);
  const staff = await read(supabase.from('users').select('id,role,is_active').eq('id', staffId).eq('school_id', user.school_id).maybeSingle());
  if (!staff || staff.is_active === false || ['parent','student','saas_owner'].includes(staff.role)) fail(400, 'Select an active staff member.');
  const base = money(req.body?.base_salary), allowances = components(req.body?.allowances), deductions = components(req.body?.deductions);
  if (kobo(base) + allowances.reduce((s,x)=>s+kobo(x.amount),0) < deductions.reduce((s,x)=>s+kobo(x.amount),0)) fail(400, 'Deductions cannot exceed gross salary.');
  try {
    await read(supabase.from('payroll_profiles').upsert({ school_id: user.school_id, staff_id: staffId, base_salary: base, allowances, deductions, updated_at: new Date().toISOString() }, { onConflict: 'school_id,staff_id' }));
  } catch (error) {
    if (['42P01','PGRST205','PGRST204','42P10'].includes(error?.code)) {
      console.error('[payroll profile schema]', error.code);
      fail(503, 'Payroll storage is not ready. Ask the administrator to confirm the school finance migration was applied.');
    }
    if (error?.code === '23503') fail(409, 'This staff record is no longer available. Refresh the staff list.');
    if (error?.code === '22003') fail(400, 'A salary amount exceeds the supported range.');
    throw error;
  }
  return { ok: true };
}));
const adjustmentCategories = new Set(['late', 'absence', 'other']);
router.post('/payroll/adjustment-rules', handle(async req => {
  const user = await manager(req);
  const school = await read(supabase.from('schools').select('payroll_adjustment_templates').eq('id', user.school_id).maybeSingle());
  return { templates: school?.payroll_adjustment_templates || [] };
}));
router.post('/payroll/save-adjustment-rules', handle(async req => {
  const user = await manager(req), input = req.body?.templates;
  if (!Array.isArray(input) || input.length > 30) fail(400, 'Use at most 30 adjustment templates.');
  const templates = input.map(t => {
    const name = String(t?.name || '').trim().slice(0, 80);
    if (!name || !adjustmentCategories.has(t?.category)) fail(400, 'Enter a name and category for each template.');
    return { name, category: t.category, suggested_amount: money(t.suggested_amount ?? 0) };
  });
  await read(supabase.from('schools').update({ payroll_adjustment_templates: templates }).eq('id', user.school_id));
  return { templates };
}));
router.post('/payroll/adjustment', handle(async req => {
  const user = await manager(req), input = req.body || {}, action = input.action;
  if (!['create','approve','reject'].includes(action)) fail(400, 'Choose an adjustment action.');
  const creating = action === 'create';
  if (creating && (!adjustmentCategories.has(input.category) || !/^\d{4}-\d{2}-\d{2}$/.test(String(input.occurred_on || '')))) {
    fail(400, 'Choose a category and a valid incident date.');
  }
  const name = String(input.name || '').trim().slice(0, 80);
  const note = String(input.note || '').trim().slice(0, 500);
  const basis = String(input.legal_basis || '').trim().slice(0, 500);
  if (creating && (!name || !note)) fail(400, 'Enter an incident name and details.');
  if (action === 'reject' && !note) fail(400, 'Enter a reason for rejection.');
  if (action === 'approve' && (!basis || input.confirmed !== true)) fail(400, 'Confirm the lawful basis before approving.');
  try {
    const record = await read(supabase.rpc('update_school_payroll_adjustment', {
      p_school_id:user.school_id, p_item_id:id(input.item_id), p_actor:user.id, p_action:action,
      p_adjustment_id:creating ? null : id(input.adjustment_id), p_category:creating ? input.category : null,
      p_name:creating ? name : null, p_amount:creating ? money(input.amount ?? 0) : null,
      p_occurred_on:creating ? input.occurred_on : null, p_note:note || null, p_basis:basis || null,
      p_confirmed:input.confirmed === true,
    }));
    return { record };
  } catch (error) {
    if (error?.code === 'P0001') fail(400, error.message);
    if (['22007','22008'].includes(error?.code)) fail(400, 'Enter a valid incident date.');
    throw error;
  }
}));
router.post('/payroll/generate', handle(async req => {
  const user = await manager(req), period = String(req.body?.period || '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) fail(400, 'Select a payroll month.');
  const existing = await read(supabase.from('payroll_runs').select('id').eq('school_id', user.school_id).eq('period', period + '-01').maybeSingle());
  if (existing) fail(409, 'A payroll already exists for this month.');
  const run = await read(supabase.rpc('create_school_payroll', { p_school_id: user.school_id, p_period: period + '-01', p_created_by: user.id }));
  return { run_id: run };
}));
router.post('/payroll/approve', handle(async req => {
  const user = await manager(req), runId = id(req.body?.run_id);
  try {
    await read(supabase.rpc('approve_school_payroll', {p_school_id:user.school_id,p_run_id:runId,p_actor:user.id}));
  } catch (error) {
    if (error?.code === 'P0001') fail(409, error.message);
    throw error;
  }
  return { ok: true };
}));
router.post('/payroll/discard', handle(async req => {
  const user = await manager(req);
  await read(supabase.rpc('discard_school_payroll', { p_school_id: user.school_id, p_run_id: id(req.body?.run_id) }));
  return { ok: true };
}));
router.post('/payroll/record', handle(async req => {
  const user = await manager(req), reference = String(req.body?.reference || '').trim().slice(0, 120);
  if (!reference) fail(400, 'Enter the bank payment reference.');
  await read(supabase.rpc('record_school_payroll_payment', { p_school_id: user.school_id, p_item_id: id(req.body?.item_id), p_reference: reference, p_actor: user.id }));
  return { ok: true };
}));
router.post('/payroll/mine', handle(async req => {
  const user = await account(req);
  const [items, school] = await Promise.all([
    read(supabase.from('payroll_items').select('id,staff_name,staff_role,base_salary,allowances,deductions,gross,deduction_total,net,paid_at,payment_reference,payroll_runs!inner(period,state)').eq('school_id', user.school_id).eq('staff_id', user.id).in('payroll_runs.state', ['approved','paid'])),
    read(supabase.from('schools').select('name,logo_url,address,lga,state,phone,email').eq('id', user.school_id).maybeSingle()),
  ]);
  return { items, school_name: school?.name, school };
}));
export default router;
