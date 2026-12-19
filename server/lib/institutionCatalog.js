// Suggested workflows and titles for Nigerian educational institutions.
// Titles describe an appointment and never grant an application role.
const activities = {
  lesson_plan: ['Lesson planning', 'Topic, objectives and teaching materials'],
  attendance: ['Attendance follow-up', 'Group, absences and follow-up actions'],
  assessment: ['Assessment preparation', 'Assessment, marking plan and feedback'],
  staff_meeting: ['Staff meeting', 'Agenda, decisions and next actions'],
  learner_support: ['Learner support', 'Support provided and follow-up'],
  parent_contact: ['Parent or guardian meeting', 'Purpose, outcome and next steps'],
  child_observation: ['Early years observation', 'Development area, observation and next steps'],
  play_session: ['Play-based learning', 'Activity, materials and learning observed'],
  care_handover: ['Care and handover', 'Care arrangements and handover notes'],
  reading: ['Reading and numeracy practice', 'Group, skill and progress'],
  homework_review: ['Homework review', 'Task, feedback and follow-up'],
  practical: ['Practical session', 'Topic, equipment and outcome'],
  exam_prep: ['Examination preparation', 'Class, revision topics and progress'],
  lab: ['Laboratory session', 'Experiment, materials and observations'],
  workshop: ['Workshop practice', 'Trade, task, equipment and outcome'],
  competency: ['Competency assessment', 'Skill, assessment criteria and outcome'],
  equipment: ['Equipment maintenance log', 'Equipment, condition and action taken'],
  computer_lab: ['Computer lab session', 'Software or equipment, task and outcome'],
  project: ['Project supervision', 'Project, milestone, feedback and next steps'],
  quran_recitation: ['Qur’an recitation', 'Surah or passage, group and progress'],
  memorisation: ['Tahfeez memorisation', 'Surah or ayah range and progress'],
  revision: ['Muraja’ah / revision', 'Passage, revision outcome and next target'],
  tajweed: ['Tajweed practice', 'Rule, passage and corrections'],
  islamic_studies: ['Islamic studies lesson', 'Subject, topic and learning outcome'],
  lecture: ['Lecture delivery', 'Course, topic, learning outcome and materials'],
  course_assessment: ['Course assessment', 'Course, assessment and marking progress'],
  research: ['Research supervision', 'Project stage, feedback and next milestone'],
  departmental: ['Departmental meeting', 'Department, decisions and actions'],
  tutorial: ['Tutorial session', 'Module, topic and learner feedback'],
  admissions_review: ['Admissions review', 'Application review, decision and follow-up'],
  records_update: ['Student records update', 'Records updated and outstanding actions'],
  finance_reconciliation: ['Finance reconciliation', 'Period, records reconciled and follow-up'],
  resource_inventory: ['Resource inventory', 'Items checked, condition and actions'],
  library_support: ['Library activity', 'Resources, loans and learner support'],
};

const common = ['lesson_plan', 'attendance', 'assessment', 'staff_meeting', 'learner_support', 'parent_contact'];
const operations = ['admissions_review','records_update','finance_reconciliation','resource_inventory','library_support'];
const operationsTitles = ['School Secretary','Admissions Officer','Bursar','Accountant','Librarian','Facilities Officer'];
const activityFields = {
  lesson_plan: [['topic','Topic'],['objectives','Learning objectives'],['materials','Materials']],
  attendance: [['group','Class or group'],['absences','Absences noted'],['action','Follow-up action']],
  assessment: [['assessment','Assessment'],['plan','Marking plan'],['feedback','Feedback']],
  staff_meeting: [['agenda','Agenda'],['decisions','Decisions'],['actions','Next actions']],
  learner_support: [['support','Support provided'],['follow_up','Follow-up']],
  parent_contact: [['purpose','Meeting purpose'],['outcome','Outcome'],['next_step','Next step']],
  child_observation: [['area','Development area'],['observation','Observation'],['next_step','Next step']],
  play_session: [['activity','Play activity'],['materials','Materials'],['outcome','Learning observed']],
  care_handover: [['care','Care arrangements'],['handover','Handover notes']],
  reading: [['skill','Reading or numeracy skill'],['progress','Progress'],['next_step','Next step']],
  homework_review: [['task','Homework task'],['feedback','Feedback'],['follow_up','Follow-up']],
  practical: [['topic','Practical topic'],['equipment','Equipment'],['outcome','Outcome']],
  exam_prep: [['topics','Revision topics'],['progress','Progress']],
  lab: [['experiment','Experiment'],['materials','Materials'],['observations','Observations']],
  workshop: [['trade','Trade'],['task','Practical task'],['outcome','Outcome']],
  competency: [['skill','Skill assessed'],['criteria','Assessment criteria'],['outcome','Outcome']],
  equipment: [['equipment','Equipment'],['condition','Condition'],['action','Action taken']],
  computer_lab: [['software','Software or equipment'],['task','Lab task'],['outcome','Outcome']],
  project: [['project','Project'],['milestone','Milestone'],['feedback','Feedback']],
  quran_recitation: [['passage','Surah or passage'],['progress','Recitation progress']],
  memorisation: [['range','Surah / ayah range'],['progress','Memorisation progress'],['target','Next target']],
  revision: [['passage','Passage revised'],['outcome','Revision outcome'],['target','Next target']],
  tajweed: [['rule','Tajweed rule'],['passage','Passage'],['corrections','Corrections']],
  islamic_studies: [['subject','Subject'],['topic','Topic'],['outcome','Learning outcome']],
  lecture: [['course','Course'],['topic','Lecture topic'],['outcome','Learning outcome']],
  course_assessment: [['course','Course'],['assessment','Assessment'],['progress','Marking progress']],
  research: [['project','Research project'],['stage','Current stage'],['next_step','Next milestone']],
  departmental: [['department','Department'],['decisions','Decisions'],['actions','Action items']],
  tutorial: [['module','Course or module'],['topic','Topic'],['feedback','Learner feedback']],
  admissions_review: [['application','Application reference'],['decision','Review outcome'],['follow_up','Follow-up']],
  records_update: [['record','Record category'],['update','Update made'],['pending','Outstanding actions']],
  finance_reconciliation: [['period','Period'],['records','Records reconciled'],['follow_up','Follow-up']],
  resource_inventory: [['items','Items checked'],['condition','Condition'],['actions','Actions']],
  library_support: [['resources','Resources or loans'],['outcome','Outcome']],
};
const tertiary = ['lecture', 'tutorial', 'course_assessment', 'research', 'departmental', 'lab'];
const profiles = {
  nursery: { label: 'Nursery / Early Years', period: 'Term', unit: 'Subject', titles: ['Head Teacher', 'Early Years Coordinator', 'Nursery Teacher', 'Teaching Assistant', 'Caregiver'], activities: ['child_observation', 'play_session', 'care_handover', ...common] },
  primary: { label: 'Primary School', period: 'Term', unit: 'Subject', titles: ['Head Teacher', 'Headmaster', 'Headmistress', 'Assistant Head Teacher', 'Class Teacher', 'Subject Teacher', 'School Counsellor'], activities: ['reading', 'homework_review', ...common] },
  secondary: { label: 'Secondary School', period: 'Term', unit: 'Subject', titles: ['Principal', 'Vice Principal (Academics)', 'Vice Principal (Administration)', 'Head of Department', 'Subject Teacher', 'Exam Officer'], activities: ['practical', 'exam_prep', 'lab', 'homework_review', ...common] },
  o_level: { label: 'Primary / Secondary School', period: 'Term', unit: 'Subject', titles: ['Head Teacher', 'Principal', 'Vice Principal (Academics)', 'Head of Department', 'Class Teacher', 'Subject Teacher', 'Exam Officer'], activities: ['reading', 'homework_review', 'practical', 'exam_prep', 'lab', ...common] },
  vocational: { label: 'Vocational Training Centre', period: 'Semester', unit: 'Course', titles: ['Centre Director', 'Training Coordinator', 'Head of Trade', 'Master Trainer', 'Instructor', 'Workshop Technician', 'Assessment Officer'], activities: ['workshop', 'competency', 'equipment', 'project', 'attendance', 'staff_meeting', 'learner_support', 'assessment'] },
  computer_training: { label: 'Computer Training Institute', period: 'Semester', unit: 'Course', titles: ['Institute Director', 'Training Coordinator', 'Lead Instructor', 'Computer Instructor', 'Lab Supervisor', 'Assessment Officer'], activities: ['computer_lab', 'project', 'competency', 'equipment', 'tutorial', 'attendance', 'staff_meeting', 'learner_support', 'assessment'] },
  islamic: { label: 'Islamiyya / Islamic Institute', period: 'Term', unit: 'Subject', titles: ['Mudir / Head of School', 'Deputy Mudir', 'Islamic Studies Teacher', 'Qur’an Teacher', 'Arabic Teacher', 'Exam Officer'], activities: ['quran_recitation', 'tajweed', 'islamic_studies', 'revision', ...common] },
  tahfeez: { label: 'Tahfeez School', period: 'Term', unit: 'Subject', titles: ['Mudir / Head of School', 'Tahfeez Coordinator', 'Hifz Teacher', 'Tajweed Teacher', 'Qur’an Teacher'], activities: ['memorisation', 'revision', 'quran_recitation', 'tajweed', 'attendance', 'assessment', 'staff_meeting', 'learner_support', 'parent_contact'] },
  tertiary: { label: 'Tertiary Institution', period: 'Semester', unit: 'Course', titles: ['Vice-Chancellor', 'Rector', 'Provost', 'Director', 'Dean', 'Head of Department', 'Lecturer', 'Assistant Lecturer', 'Registrar', 'Laboratory Technologist'], activities: [...tertiary, 'attendance', 'staff_meeting', 'learner_support'] },
  tutorial_center: { label: 'Tutorial / Coaching Centre', period: 'Term', unit: 'Subject', titles: ['Centre Director', 'Academic Coordinator', 'Tutor', 'Exam Coordinator'], activities: ['tutorial', 'exam_prep', 'homework_review', ...common] },
  other: { label: 'Other Institution', period: 'Period', unit: 'Module', titles: ['Director', 'Academic Coordinator', 'Instructor', 'Administrator'], activities: common },
};

const aliases = {
  nursery_school: 'nursery', early_years: 'nursery', primary_school: 'primary', secondary_school: 'secondary',
  both: 'o_level', primary_secondary: 'o_level', basic_school: 'o_level',
  islamiyya: 'islamic', islamic_institute: 'islamic', tahfiz: 'tahfeez', tahfizh: 'tahfeez',
  vocational_training: 'vocational', technical: 'vocational', technical_college: 'vocational',
  computer_institute: 'computer_training', computer_training_centre: 'computer_training',
  tertiary_institute: 'tertiary', university: 'tertiary', polytechnic: 'tertiary', college: 'tertiary',
};
export function institutionType(value) {
  const key = String(value || 'o_level').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return aliases[key] || (profiles[key] ? key : 'other');
}
export function institutionProfile(value) {
  const key = institutionType(value);
  const profile = profiles[key];
  return { key, ...profile,
    titles: [...new Set([...profile.titles, ...operationsTitles])],
    activities: [...new Set([...profile.activities, ...operations])].map(id => ({
      id, label: activities[id][0], prompt: activities[id][1],
      fields: (activityFields[id] || []).map(([key,label]) => ({key,label})),
    })),
  };
}
export function institutionProfiles() {
  return Object.keys(profiles).map(institutionProfile);
}

// Suggested duties can be changed by the school for each appointment.
export function suggestedTitleActivities(title, profile) {
  const name = String(title || '').toLowerCase();
  let duties;
  if (/bursar|accountant|finance/.test(name)) {
    duties = ['finance_reconciliation','staff_meeting'];
  } else if (/librarian|library/.test(name)) {
    duties = ['library_support','resource_inventory','learner_support','staff_meeting'];
  } else if (/facilities|store|inventory/.test(name)) {
    duties = ['resource_inventory','equipment','staff_meeting'];
  } else if (/admissions|secretary|registrar|records/.test(name)) {
    duties = ['admissions_review','records_update','attendance','staff_meeting','departmental'];
  } else if (/principal|chancellor|rector|provost|director|head teacher|headmaster|headmistress|mudir|dean|head of|coordinator/.test(name)) {
    duties = ['staff_meeting','departmental','attendance','assessment','course_assessment','learner_support','parent_contact','research','exam_prep'];
  } else if (/exam|assessment|registrar/.test(name)) {
    duties = ['assessment','course_assessment','competency','exam_prep','attendance','departmental','staff_meeting'];
  } else if (/technician|technologist|lab supervisor|workshop/.test(name)) {
    duties = ['equipment','lab','computer_lab','workshop','practical','competency','staff_meeting'];
  } else if (/caregiver|assistant/.test(name) && !/lecturer/.test(name)) {
    duties = ['child_observation','play_session','care_handover','learner_support','attendance','lesson_plan','staff_meeting'];
  } else if (/hifz|tajweed|qur.?an/.test(name)) {
    duties = ['memorisation','revision','quran_recitation','tajweed','lesson_plan','assessment','attendance','learner_support','staff_meeting'];
  } else {
    duties = profile.activities.map(a => a.id).filter(id => id !== 'departmental' && id !== 'equipment' && !operations.includes(id));
  }
  return profile.activities.filter(a => duties.includes(a.id)).map(a => a.id);
}
