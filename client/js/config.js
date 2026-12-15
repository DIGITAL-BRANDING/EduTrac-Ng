// EduTrack NG — Client Configuration
// Localhost must be explicitly configured for a local/staging Supabase project
// so local testing can never write to production by accident.
const isLocalEduTrac = ['localhost', '127.0.0.1'].includes(window.location.hostname);
let localEduTracConfig = {};

if (isLocalEduTrac) {
  try {
    localEduTracConfig = JSON.parse(localStorage.getItem('EDUTRAC_LOCAL_CONFIG') || '{}');
  } catch (error) {
    console.warn('EduTrac: invalid EDUTRAC_LOCAL_CONFIG in localStorage.', error);
  }
}

window.__EDUTRAC_CONFIG__ = {
  SUPABASE_URL: isLocalEduTrac
    ? (localEduTracConfig.SUPABASE_URL || '')
    : 'https://nbgdjwuoiglkrmdeezsk.supabase.co',
  SUPABASE_ANON_KEY: isLocalEduTrac
    ? (localEduTracConfig.SUPABASE_ANON_KEY || '')
    : 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5iZ2Rqd3VvaWdsa3JtZGVlenNrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzQxODM5ODgsImV4cCI6MjA4OTc1OTk4OH0.x2pGldYnTMZSNMARQ2H4IBIWrUL2OtVQVOoWzkhU_Xg',
  API_BASE_URL: isLocalEduTrac
    ? 'http://127.0.0.1:5000'
    // Keep this equal to the public domain generated for the Railway API.
    // Cloudflare Pages calls the API directly, so Railway CORS must allow the Pages origin.
    : 'https://edutrac-ng-production-b00c43df.up.railway.app'
};
