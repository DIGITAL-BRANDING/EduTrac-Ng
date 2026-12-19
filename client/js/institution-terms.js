// Shared academic terminology for existing school records.
function institutionAcademicLabels(type) {
  const key = String(type || 'o_level').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const semester = ['tertiary','tertiary_institute','university','polytechnic','college',
    'vocational','vocational_training','technical','technical_college',
    'computer_training','computer_training_centre','computer_institute'].includes(key);
  const tertiary = ['tertiary','tertiary_institute','university','polytechnic','college'].includes(key);
  return {
    period: key === 'other' ? 'Period' : semester ? 'Semester' : 'Term',
    session: tertiary ? 'Academic Year' : 'Academic Session',
    unit: semester ? 'Course' : key === 'other' ? 'Module' : 'Subject',
  };
}
