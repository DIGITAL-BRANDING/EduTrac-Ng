# Institution workflows

Each school receives suggested staff activities and appointments from its school type. The school administrator can enable activities, edit appointment titles, choose duties for each title, and assign titles to staff members. Appointment titles do not change login roles.

## Profiles

| School type | Period | Examples |
| --- | --- | --- |
| Nursery | Term | Early years observation, play, care handover |
| Primary | Term | Reading and numeracy, homework review |
| Secondary | Term | Practical sessions, examination preparation, laboratory sessions |
| Vocational | Semester | Workshop practice, competency assessment, equipment logs |
| Computer training | Semester | Computer lab sessions, projects, competency assessment |
| Islamiyya | Term | Qur’an recitation, Tajweed, Islamic studies, revision |
| Tahfeez | Term | Memorisation, Muraja’ah, recitation, Tajweed |
| Tertiary | Semester | Lectures, course assessment, research supervision, departmental meetings |

Combined primary/secondary, tutorial and other institutions also have starter profiles. Admissions, records, finance, inventory and library activities are available across profiles. Institutions can adjust the suggested duties to suit their appointments.

## Deployment

1. Apply `supabase/migrations/0006_institution_workflows.sql` to the target Supabase project. In the SQL Editor, run the entire file as one query.
2. Deploy the updated Railway backend and Cloudflare frontend from this revision.
3. In the school admin portal, open **Settings → Institution activities & staff titles** or **Staff Office → Institution Workflows**.
4. Confirm the school type, save the activity and appointment settings, and assign appointments to staff. Staff can then open **Institution Activities** from their portal.

The staff form shows fields appropriate to the selected activity. Submitted records appear in the administrator’s review list. An administrator can mark a record reviewed or return it with a note for the staff member to revise.

Changing the school type loads that type’s suggested settings. Existing activity records remain available. If an old appointment is no longer in the new title list, reassign the staff member or add the title to the new list before saving.

These are internal staff activity records. Existing attendance, grade entry, fee and parent-facing daily activity features continue to use their existing workflows.
