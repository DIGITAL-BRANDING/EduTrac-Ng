// Institution activity configuration and staff log screens.
const iwEscape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;',
}[c]));
async function iwCall(path, body = {}) {
  const session = await getSession();
  if (!session?.access_token) throw new Error('Please sign in again.');
  const base = String(window.__EDUTRAC_CONFIG__?.API_BASE_URL || '').replace(/\/$/, '');
  const response = await fetch(base + '/api/institution' + path, {
    method: 'POST',
    headers: { 'Content-Type':'application/json', Authorization:'Bearer ' + session.access_token },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'The request could not be completed.');
  return result;
}
function iwToday() {
  const date = new Date();
  return [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
}
async function mountInstitutionWorkflows(mode) {
  const root = document.getElementById('pageBody');
  root.innerHTML = '<div class="iw-wrap"><div id="iwNotice" hidden role="status"></div><div id="iwContent">Loading institution workflows…</div></div>';
  const content = document.getElementById('iwContent');
  let config, staff = [], logs = [], selectedTitle = '', editing = null;
  const notice = (message, error = false) => {
    const el = document.getElementById('iwNotice');
    el.hidden = !message;
    el.className = 'iw-notice' + (error ? ' error' : '');
    el.textContent = message;
  };
  async function refresh() {
    config = await iwCall('/profile');
    const result = await Promise.all([
      iwCall('/logs', {all: mode === 'admin'}),
      mode === 'admin' ? iwCall('/staff') : Promise.resolve({staff:[]}),
    ]);
    logs = result[0].logs;
    staff = result[1].staff;
    if (mode === 'admin' && !config.isAdmin) throw new Error('School administrator access is required.');
    if (mode === 'admin') renderAdmin(); else renderStaff();
  }
  function heading(title, description) {
    return '<div class="iw-header"><div><h1>' + iwEscape(title) + '</h1><p>' + iwEscape(description) + '</p></div><span class="iw-chip">' +
      iwEscape(config.profile.label) + ' · ' + iwEscape(config.profile.period) + ' · ' + iwEscape(config.profile.unit) + '</span></div>';
  }
  function logList(admin) {
    if (!logs.length) return '<p class="iw-muted">No activity records yet.</p>';
    return logs.map(log => '<article class="iw-log"><span class="iw-chip">' + iwEscape(log.activity_label) + '</span> ' +
      '<span class="iw-chip">' + iwEscape(log.status) + '</span><h3>' + iwEscape(log.title) + '</h3>' +
      '<p class="iw-muted">' + iwEscape(log.activity_date) + (admin ? ' · ' + iwEscape(log.staff_name) : '') +
      (log.scope ? ' · ' + iwEscape(log.scope) : '') + '</p><p class="iw-detail">' + iwEscape(log.details) + '</p>' +
      (Array.isArray(log.field_values) && log.field_values.length ? '<dl class="iw-values">' +
        log.field_values.map(f => '<div><dt>' + iwEscape(f.label) + '</dt><dd>' + iwEscape(f.value) + '</dd></div>').join('') + '</dl>' : '') +
      (log.review_note ? '<p class="iw-muted">Review note · ' + iwEscape(log.review_note) + '</p>' : '') +
      (admin && log.status === 'submitted' ? '<div class="iw-actions"><button class="btn btn--secondary btn--sm" data-review="reviewed" data-id="' + iwEscape(log.id) + '">Mark reviewed</button>' +
        '<button class="btn btn--ghost btn--sm" data-review="returned" data-id="' + iwEscape(log.id) + '">Return for changes</button></div>' : '') +
      (!admin && log.status === 'returned' ? '<button class="btn btn--secondary btn--sm" data-edit="' + iwEscape(log.id) + '">Edit and resubmit</button>' : '') +
      '</article>').join('');
  }
  function renderAdmin() {
    selectedTitle = config.titles.includes(selectedTitle) ? selectedTitle : config.titles[0] || '';
    content.innerHTML = heading('Institution workflows', 'Choose the activities and appointments used by your institution.') +
      '<section class="iw-panel"><h2>Activity settings</h2><p class="iw-muted">Enabled activities are available to staff according to their appointment. Changing the school type loads that type’s suggestions.</p>' +
      '<div class="iw-grid" id="iwEnabled" style="margin-top:14px">' + config.profile.activities.map(a =>
        '<label class="iw-option"><input type="checkbox" value="' + iwEscape(a.id) + '"' + (config.enabled.includes(a.id) ? ' checked' : '') +
        '><span><strong>' + iwEscape(a.label) + '</strong><small>' + iwEscape(a.prompt) + '</small></span></label>').join('') + '</div></section>' +
      '<section class="iw-panel"><h2>Staff appointments</h2><p class="iw-muted">Edit the titles used by your school. Titles describe duties and do not change login roles.</p>' +
      '<label class="iw-field">Titles, one per line<textarea id="iwTitles" maxlength="4040">' + iwEscape(config.titles.join('\n')) + '</textarea></label>' +
      '<button class="btn btn--secondary" id="iwUpdateTitles">Update title list</button>' +
      '<label class="iw-field">Appointment<select id="iwTitleSelect"></select></label><div class="iw-grid" id="iwDuties"></div>' +
      '<div class="iw-actions"><button class="btn btn--primary" id="iwSave">Save workflow settings</button></div></section>' +
      '<section class="iw-panel"><h2>Assign staff titles</h2><p class="iw-muted">Select a staff member and their appointment.</p>' +
      '<div class="iw-split"><label class="iw-field">Staff member<select id="iwStaff"></select></label>' +
      '<label class="iw-field">Appointment<select id="iwStaffTitle"></select></label></div>' +
      '<button class="btn btn--primary" id="iwAssign">Save appointment</button></section>' +
      '<section class="iw-panel"><h2>Activity review</h2><p class="iw-muted">Latest 200 submissions across the institution.</p>' + logList(true) + '</section>';
    const enabled = document.getElementById('iwEnabled');
    const select = document.getElementById('iwTitleSelect');
    const duties = document.getElementById('iwDuties');
    function showDuties() {
      const current = config.titleActivities[selectedTitle] || [];
      duties.innerHTML = selectedTitle ? config.profile.activities.map(a =>
        '<label class="iw-option"><input type="checkbox" value="' + iwEscape(a.id) + '"' + (current.includes(a.id) ? ' checked' : '') +
        (config.enabled.includes(a.id) ? '' : ' disabled') + '><span>' + iwEscape(a.label) +
        (config.enabled.includes(a.id) ? '' : '<small>Disabled for institution</small>') + '</span></label>').join('') : '<p>No appointments.</p>';
    }
    function showTitles() {
      select.innerHTML = config.titles.map(t => '<option value="' + iwEscape(t) + '">' + iwEscape(t) + '</option>').join('');
      select.value = selectedTitle;
      showDuties();
      updateStaffTitles();
    }
    const staffSelect = document.getElementById('iwStaff'), titleSelect = document.getElementById('iwStaffTitle');
    staffSelect.innerHTML = staff.map(u => '<option value="' + iwEscape(u.id) + '">' + iwEscape(u.name) + ' · ' + iwEscape(u.role) + '</option>').join('');
    function updateStaffTitles() {
      const assigned = staff.find(u => u.id === staffSelect.value)?.title || '';
      const titles = [...new Set([...config.titles, ...(assigned ? [assigned] : [])])];
      titleSelect.innerHTML = '<option value="">No appointment</option>' + titles.map(t => '<option value="' + iwEscape(t) + '">' + iwEscape(t) + '</option>').join('');
      titleSelect.value = assigned;
    }
    staffSelect.onchange = updateStaffTitles;
    select.onchange = () => { selectedTitle = select.value; showDuties(); };
    duties.onchange = () => {
      const retained = (config.titleActivities[selectedTitle] || []).filter(id => !config.enabled.includes(id));
      config.titleActivities[selectedTitle] = [...retained, ...Array.from(duties.querySelectorAll('input:checked:not(:disabled)')).map(i => i.value)];
    };
    enabled.onchange = () => {
      config.enabled = Array.from(enabled.querySelectorAll('input:checked')).map(i => i.value);
      showDuties();
    };
    document.getElementById('iwUpdateTitles').onclick = () => {
      const titles = [...new Set(document.getElementById('iwTitles').value.split(/\r?\n/).map(t => t.trim()).filter(Boolean))];
      if (!titles.length || titles.length > 40 || titles.some(t => t.length > 100)) return notice('Enter 1–40 titles, each up to 100 characters.', true);
      config.titles = titles;
      config.titleActivities = Object.fromEntries(titles.map(t => [t, config.titleActivities[t] || []]));
      selectedTitle = titles.includes(selectedTitle) ? selectedTitle : titles[0];
      showTitles();
      notice('Title list updated. Choose duties for each title, then save settings.');
    };
    document.getElementById('iwSave').onclick = async e => {
      const button = e.currentTarget;
      const typed = [...new Set(document.getElementById('iwTitles').value.split(/\r?\n/).map(t => t.trim()).filter(Boolean))];
      if (JSON.stringify(typed) !== JSON.stringify(config.titles)) return notice('Update the title list before saving.', true);
      button.disabled = true;
      try {
        await iwCall('/settings', { enabled:config.enabled, titles:config.titles, titleActivities:config.titleActivities });
        await refresh(); notice('Workflow settings saved.');
      } catch (error) { notice(error.message, true); } finally { button.disabled = false; }
    };
    document.getElementById('iwAssign').onclick = async e => {
      if (!staffSelect.value) return notice('No staff member is available.', true);
      const button = e.currentTarget;
      button.disabled = true;
      try {
        await iwCall('/title', {user_id:staffSelect.value, title:titleSelect.value});
        staff = (await iwCall('/staff')).staff;
        updateStaffTitles(); notice('Staff appointment saved.');
      } catch (error) { notice(error.message, true); } finally { button.disabled = false; }
    };
    content.querySelectorAll('[data-review]').forEach(button => {
      button.onclick = async () => {
        const status = button.dataset.review;
        const note = status === 'returned' ? window.prompt('What changes should the staff member make?') : '';
        if (note === null || (status === 'returned' && !note.trim())) return;
        button.disabled = true;
        try { await iwCall('/review', {id:button.dataset.id,status,note}); await refresh(); notice('Review saved.'); }
        catch (error) { notice(error.message, true); button.disabled = false; }
      };
    });
    showTitles();
  }
  function renderStaff() {
    const available = config.profile.activities.filter(a => config.available.includes(a.id));
    const old = editing && logs.find(l => l.id === editing);
    const selected = old?.activity_key || available[0]?.id || '';
    content.innerHTML = heading('Staff activities', (config.myTitle || 'Staff') + ' · Record your institution duties and follow up on reviews.') +
      '<section class="iw-panel"><h2>' + (old ? 'Edit returned activity' : 'Record an activity') + '</h2>' +
      (available.length ? '<form id="iwForm"><label class="iw-field">Activity<select id="iwActivity" ' + (old ? 'disabled' : '') + '>' +
        available.map(a => '<option value="' + iwEscape(a.id) + '"' + (a.id === selected ? ' selected' : '') + '>' + iwEscape(a.label) + '</option>').join('') +
        '</select><small id="iwPrompt"></small></label><div class="iw-split"><label class="iw-field">Date<input type="date" id="iwDate" required value="' + iwEscape(old?.activity_date || iwToday()) + '"' + (old ? ' disabled' : '') + '></label>' +
        '<label class="iw-field">Class, course or group<input id="iwScope" maxlength="160" value="' + iwEscape(old?.scope || '') + '"' + (old ? ' disabled' : '') + '></label></div>' +
        '<label class="iw-field">Title<input id="iwTitle" required maxlength="180" value="' + iwEscape(old?.title || '') + '"></label>' +
        '<div id="iwActivityFields"></div>' +
        '<label class="iw-field">Details<textarea id="iwDetails" required maxlength="6000">' + iwEscape(old?.details || '') + '</textarea></label>' +
        '<div class="iw-actions"><button class="btn btn--primary" type="submit">' + (old ? 'Resubmit' : 'Submit activity') + '</button>' +
        (old ? '<button class="btn btn--ghost" type="button" id="iwCancel">Cancel</button>' : '') + '</div></form>'
        : '<p class="iw-muted">No activities are enabled for your appointment. Ask your school administrator.</p>') +
      '</section><section class="iw-panel"><h2>My activity history</h2>' + logList(false) + '</section>';
    const form = document.getElementById('iwForm');
    if (form) {
      const activity = document.getElementById('iwActivity');
      const prompt = document.getElementById('iwPrompt');
      const showPrompt = () => {
        const selectedActivity = available.find(a => a.id === activity.value);
        prompt.textContent = selectedActivity?.prompt || '';
        const previous = new Map((old?.field_values || []).map(f => [f.key, f.value]));
        document.getElementById('iwActivityFields').innerHTML = (selectedActivity?.fields || []).map(field =>
          '<label class="iw-field">' + iwEscape(field.label) + '<input required maxlength="500" data-field="' + iwEscape(field.key) +
          '" value="' + iwEscape(previous.get(field.key) || '') + '"></label>').join('');
      };
      activity.onchange = showPrompt; showPrompt();
      form.onsubmit = async e => {
        e.preventDefault();
        const button = form.querySelector('[type=submit]'); button.disabled = true;
        const fields = Object.fromEntries(Array.from(form.querySelectorAll('[data-field]')).map(input => [input.dataset.field, input.value]));
        const body = {title:document.getElementById('iwTitle').value, details:document.getElementById('iwDetails').value, fields};
        try {
          if (old) await iwCall('/resubmit', {...body,id:old.id});
          else await iwCall('/submit', {...body, activity_key:activity.value, activity_date:document.getElementById('iwDate').value, scope:document.getElementById('iwScope').value});
          editing = null; await refresh(); notice('Activity submitted.');
        } catch (error) { notice(error.message, true); button.disabled = false; }
      };
    }
    document.getElementById('iwCancel')?.addEventListener('click', () => { editing = null; renderStaff(); });
    content.querySelectorAll('[data-edit]').forEach(button => {
      button.onclick = () => {
        const log = logs.find(l => l.id === button.dataset.edit);
        if (!config.available.includes(log.activity_key)) return notice('This activity is no longer enabled. Contact your administrator.', true);
        editing = log.id; renderStaff(); window.scrollTo({top:0,behavior:'smooth'});
      };
    });
  }
  try { await refresh(); }
  catch (error) {
    content.textContent = 'Institution workflows could not be loaded.';
    notice(error.message, true);
  }
}
