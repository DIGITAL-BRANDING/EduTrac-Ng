import express from 'express';
import supabase from '../supabaseClient.js';
import { getAuthUser } from '../utils/auth.js';
import { institutionProfile, suggestedTitleActivities } from '../lib/institutionCatalog.js';

const router = express.Router();
const staffRoles = new Set(['admin','teacher','exam_officer','vp_academic','vp_admin','registrar','bursary','accountant']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
class WorkflowError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new WorkflowError(status, message); };
const read = async query => {
  const { data, error } = await query;
  if (error) throw error;
  return data;
};
const text = (value, limit, required = false) => {
  if (value != null && typeof value !== 'string') fail(400, 'Invalid text value.');
  const result = (value || '').trim();
  if ((required && !result) || result.length > limit) fail(400, 'Check the required fields and their length.');
  return result;
};
const identifier = value => typeof value === 'string' && uuid.test(value) ? value : fail(400, 'Invalid record identifier.');
function activityValues(activity, values) {
  return activity.fields.map(field => ({
    key: field.key, label: field.label, value: text(values?.[field.key], 500, true),
  }));
}

router.use(async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  try {
    const auth = await getAuthUser(supabase, req);
    if (auth.error) return res.status(auth.status).json({ error: auth.error });
    if (!auth.user.school_id || !staffRoles.has(auth.user.role)) return res.status(403).json({ error: 'A school staff account is required.' });
    req.staff = auth.user;
    next();
  } catch { res.status(500).json({ error: 'Could not load your school account.' }); }
});
const route = fn => async (req, res) => {
  try { res.json(await fn(req)); }
  catch (error) {
    if (error instanceof WorkflowError) return res.status(error.status).json({ error: error.message });
    console.error('[institution workflows]', error?.code || error?.name || 'DATABASE_ERROR');
    res.status(500).json({ error: 'Could not complete the request. Check the institution workflows migration and try again.' });
  }
};
const admin = req => { if (req.staff.role !== 'admin') fail(403, 'School administrator access is required.'); };
async function configuration(schoolId) {
  const [school, saved] = await Promise.all([
    read(supabase.from('schools').select('school_type').eq('id', schoolId).single()),
    read(supabase.from('institution_workflow_settings').select('*').eq('school_id', schoolId).maybeSingle()),
  ]);
  const profile = institutionProfile(school.school_type);
  const sameProfile = saved?.profile_type === profile.key;
  const titles = sameProfile && Array.isArray(saved.rank_titles) ? saved.rank_titles : profile.titles;
  const titleActivities = Object.fromEntries(titles.map(title => [
    title, sameProfile && Array.isArray(saved.title_activities?.[title])
      ? saved.title_activities[title].filter(id => profile.activities.some(a => a.id === id))
      : suggestedTitleActivities(title, profile),
  ]));
  return {
    profile,
    enabled: sameProfile ? saved.enabled_activities.filter(id => profile.activities.some(a => a.id === id)) : profile.activities.map(a => a.id),
    titles, titleActivities,
  };
}
function availableActivities(config, staff, title) {
  if (staff.role === 'admin') return config.enabled;
  let duties = config.titleActivities[title];
  if (!duties) {
    const roleTitle = { teacher: 'Subject Teacher', exam_officer: 'Exam Officer', vp_academic: 'Principal',
      vp_admin: 'Principal', registrar: 'Registrar', bursary: 'Registrar', accountant: 'Registrar' }[staff.role];
    duties = suggestedTitleActivities(roleTitle || 'Staff', config.profile);
  }
  return config.enabled.filter(id => duties.includes(id));
}
router.post('/profile', route(async req => {
  const config = await configuration(req.staff.school_id);
  const title = await read(supabase.from('institution_staff_titles').select('title').eq('school_id', req.staff.school_id).eq('user_id', req.staff.id).maybeSingle());
  return { ...config, myTitle: title?.title || '', available: availableActivities(config, req.staff, title?.title),
    isAdmin: req.staff.role === 'admin' };
}));
router.post('/settings', route(async req => {
  admin(req);
  const { profile } = await configuration(req.staff.school_id);
  if (!Array.isArray(req.body.enabled) || req.body.enabled.some(id => !profile.activities.some(a => a.id === id))) fail(400, 'Choose activities for this institution type.');
  if (!Array.isArray(req.body.titles) || req.body.titles.length > 40) fail(400, 'Provide up to 40 staff titles.');
  const titles = [...new Set(req.body.titles.map(t => text(t, 100, true)))];
  if (!titles.length) fail(400, 'Provide at least one staff title.');
  const assigned = await read(supabase.from('institution_staff_titles').select('title').eq('school_id', req.staff.school_id));
  if (assigned.some(row => !titles.includes(row.title))) fail(409, 'Reassign staff using removed titles before saving the title list.');
  const enabled = [...new Set(req.body.enabled)];
  const titleActivities = {};
  for (const title of titles) {
    const selected = req.body.titleActivities?.[title] ?? suggestedTitleActivities(title, profile);
    if (!Array.isArray(selected) || selected.some(id => !profile.activities.some(a => a.id === id))) fail(400, 'Choose valid duties for each title.');
    titleActivities[title] = [...new Set(selected)];
  }
  await read(supabase.from('institution_workflow_settings').upsert({
    school_id: req.staff.school_id, profile_type: profile.key, enabled_activities: enabled,
    rank_titles: titles, title_activities: titleActivities, updated_at: new Date().toISOString(),
  }));
  return { enabled, titles, titleActivities };
}));
async function staffDirectory(schoolId) {
  const [users, titles] = await Promise.all([
    read(supabase.from('users').select('id,full_name,role,roles,is_active').eq('school_id', schoolId).order('full_name')),
    read(supabase.from('institution_staff_titles').select('user_id,title').eq('school_id', schoolId)),
  ]);
  const byId = new Map(titles.map(t => [t.user_id, t.title]));
  return users.filter(u => u.is_active !== false && (staffRoles.has(u.role) || (u.roles || []).some(r => staffRoles.has(r))))
    .map(u => ({ id: u.id, name: u.full_name, role: u.role, title: byId.get(u.id) || '' }));
}
router.post('/staff', route(async req => {
  admin(req);
  return { staff: await staffDirectory(req.staff.school_id) };
}));
router.post('/title', route(async req => {
  admin(req);
  const userId = identifier(req.body.user_id);
  const staff = await staffDirectory(req.staff.school_id);
  if (!staff.some(u => u.id === userId)) fail(404, 'Staff member not found.');
  const title = text(req.body.title, 100);
  if (title) {
    const config = await configuration(req.staff.school_id);
    if (!config.titles.includes(title)) fail(400, 'Add this title to the institution titles first.');
    await read(supabase.from('institution_staff_titles').upsert({
      school_id: req.staff.school_id, user_id: userId, title, updated_at: new Date().toISOString(),
    }));
  } else {
    await read(supabase.from('institution_staff_titles').delete().eq('school_id', req.staff.school_id).eq('user_id', userId));
  }
  return { ok: true };
}));
router.post('/logs', route(async req => {
  let query = supabase.from('institution_activity_logs').select('*').eq('school_id', req.staff.school_id)
    .order('activity_date', { ascending: false }).order('created_at', { ascending: false }).limit(200);
  if (req.staff.role !== 'admin' || !req.body.all) query = query.eq('user_id', req.staff.id);
  const logs = await read(query);
  const ids = [...new Set(logs.map(log => log.user_id))];
  const users = ids.length ? await read(supabase.from('users').select('id,full_name').in('id', ids).eq('school_id', req.staff.school_id)) : [];
  const names = new Map(users.map(u => [u.id, u.full_name]));
  return { logs: logs.map(log => ({ ...log, staff_name: names.get(log.user_id) || 'Staff' })) };
}));
router.post('/submit', route(async req => {
  const config = await configuration(req.staff.school_id);
  const titleRow = await read(supabase.from('institution_staff_titles').select('title').eq('school_id', req.staff.school_id).eq('user_id', req.staff.id).maybeSingle());
  const available = availableActivities(config, req.staff, titleRow?.title);
  const activity = config.profile.activities.find(a => a.id === req.body.activity_key && available.includes(a.id));
  if (!activity) fail(400, 'This activity is not enabled for your institution.');
  const date = text(req.body.activity_date, 10, true);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) fail(400, 'Choose a valid activity date.');
  const title = text(req.body.title, 180, true);
  const details = text(req.body.details, 6000, true);
  const fieldValues = activityValues(activity, req.body.fields);
  const scope = text(req.body.scope, 160);
  const term = await read(supabase.from('terms').select('id').eq('school_id', req.staff.school_id)
    .eq('is_current', true).order('created_at', { ascending: false }).limit(1).maybeSingle());
  const log = await read(supabase.from('institution_activity_logs').insert({
    school_id: req.staff.school_id, user_id: req.staff.id, activity_key: activity.id,
    activity_label: activity.label, activity_date: date, period_id: term?.id || null,
    scope: scope || null, title, details, field_values: fieldValues,
  }).select().single());
  return { log };
}));
router.post('/review', route(async req => {
  admin(req);
  const logId = identifier(req.body.id);
  const status = req.body.status;
  if (!['reviewed','returned'].includes(status)) fail(400, 'Choose a valid review outcome.');
  const note = text(req.body.note, 2000, status === 'returned');
  const log = await read(supabase.from('institution_activity_logs').update({
    status, review_note: note || null, reviewed_by: req.staff.id,
    reviewed_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  }).eq('id', logId).eq('school_id', req.staff.school_id).eq('status', 'submitted').select().maybeSingle());
  if (!log) fail(409, 'This activity has already been reviewed or is unavailable.');
  return { log };
}));
router.post('/resubmit', route(async req => {
  const logId = identifier(req.body.id);
  const config = await configuration(req.staff.school_id);
  const title = text(req.body.title, 180, true), details = text(req.body.details, 6000, true);
  const existing = await read(supabase.from('institution_activity_logs').select('activity_key').eq('id', logId)
    .eq('school_id', req.staff.school_id).eq('user_id', req.staff.id).eq('status', 'returned').maybeSingle());
  if (!existing) fail(404, 'Returned activity not found.');
  const titleRow = await read(supabase.from('institution_staff_titles').select('title').eq('school_id', req.staff.school_id).eq('user_id', req.staff.id).maybeSingle());
  if (!availableActivities(config, req.staff, titleRow?.title).includes(existing.activity_key)) fail(400, 'This activity is no longer enabled for your appointment.');
  const activity = config.profile.activities.find(a => a.id === existing.activity_key);
  if (!activity) fail(400, 'This activity is no longer available.');
  const fieldValues = activityValues(activity, req.body.fields);
  const log = await read(supabase.from('institution_activity_logs').update({
    title, details, field_values: fieldValues, status: 'submitted', review_note: null, reviewed_by: null, reviewed_at: null, updated_at: new Date().toISOString(),
  }).eq('id', logId).eq('school_id', req.staff.school_id).eq('user_id', req.staff.id).eq('status', 'returned').select().maybeSingle());
  if (!log) fail(409, 'This activity has changed. Refresh and try again.');
  return { log };
}));
export default router;
