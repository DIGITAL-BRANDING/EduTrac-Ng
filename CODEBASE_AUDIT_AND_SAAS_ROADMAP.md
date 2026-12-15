# EduTrac NG — Cikakken Audit da Roadmap zuwa SaaS mai inganci

**Ranar audit:** 13 Disamba 2026  
**Irin audit:** nazarin codebase a tsaye (static review), ba gwajin live production ba.

## Takaitaccen hukunci

EduTrac NG yana da faffadan samfur: dashboard na makaranta, sakamako da attendance, kuɗaɗe, admission, portals na iyaye/ɗalibai/ma'aikata, kayan SaaS owner, AI, PWA/offline, da Express backend. Wannan faɗin yana nuna kyakkyawan tushe na MVP.

**Sai dai a halin yanzu ba za a iya tabbatar da cewa ya shirya zama SaaS na kasuwanci mai inganci ba.** Babban dalili shi ne babu cikakken schema da tarihin RLS a repo, duk da cewa kusan dukkan amincin bayanai yana dogara da su. Akwai kuma alamun ramin tsaro a aikace-aikacen public, PIN na ɗalibai, cache na bayanai a na'urori, da dabarar role checks a browser. Provisioning da wasu workflows ba su da transaction/idempotency. README da deployment documentation sun tsufa, babu tsarin build/CI/test da ke nuna ingancin release.

### Abubuwan da ya kamata su toshe ƙaddamarwa zuwa sababbin makarantu

1. **Kawo schema na production da duk migrations cikin Git, sannan a tantance RLS, grants, RPCs da Storage policies daga tushe.** `supabase/migrations/` yana da migration biyu kawai; babu `CREATE TABLE` ko cikakken policy set. `client/README.md` yana cewa a yi amfani da `sql/SCHEMA_FINAL.sql`, amma wannan fayil ɗin babu shi.
2. **Maye gurbin public student application/tracking da RPCs guda ɗaya mai tabbatarwa da transaction.** Tracking ref ana ƙirƙirarsa daga `Date.now()` a browser; RPC ɗin `open_application_tracking` yana da amsoshin da za su iya aiki a matsayin oracle, kuma yana amfani da transaction-local setting da ba zai tsallake zuwa HTTP request na gaba ba.
3. **Cire tsohon login fallback na PIN `1234`, kuma kada a adana student session a `localStorage`.** Aikin offline logout ma yana hana fita gaba ɗaya idan babu network.
4. **Kada a yi amfani da service-role key don karantawa/gyara records ba tare da cikakken scope zuwa makaranta da transaction ba.** Musamman provisioning yana sake saita kalmar sirri ga email ɗin da ya riga ya wanzu sannan ya iya ɗaura user ɗin zuwa sabuwar makaranta.
5. **Rage AI abuse da kuɗinsa:** `/api/ai-chat` ba ya neman login; rate limit yana cikin memory na instance guda.
6. **Sanya CI, automated tests na RLS da security, environment separation, sa ido da hanyar backup/restore kafin a faɗaɗa ƙarin customers.**

## Iyakar abin da aka duba

An duba tsarin fayiloli: 84 HTML, 28 JavaScript, Express backend, migrations biyu, Netlify/Railway config, PWA/service worker, public forms, da client data/auth helpers. Ba a samu `AGENTS.md`, client build manifest, test suite, CI workflow, schema ɗin database ko `package.json` na frontend ba. Babu live access ga Supabase, Netlify, Railway, logs, billing provider ko files da ke waje da repository; saboda haka wasu abubuwan database da deploy suna buƙatar tabbatarwa a production kafin a yanke hukunci na ƙarshe.

## Findings masu muhimmanci

| Muhimmanci | Hujja a codebase | Tasiri |
|---|---|---|
| **P0 — Mai tsanani** | Babu cikakken schema/RLS source a `supabase/`; README yana nuni da `sql/SCHEMA_FINAL.sql` da ba ya nan. Migration `0002` kanta ta ce an taɓa samun dump na student data ba tare da login ba. Hoton Supabase SQL Editor da aka turo ya nuna query na `public` tables marasa RLS ya dawo `0 rows`. | Wannan sabon sakamakon yana tabbatar da cewa duk ordinary/partitioned tables na `public` da query ya kama suna da RLS a kunne—kyakkyawan mataki. Amma ba ya tabbatar da policies ɗin sun killace tenants; views ba sa cikin wannan query. Har yanzu a duba `pg_policies`, views, grants, functions da live-vs-repo schema kafin a ce an tabbatar da kariyar bayanai.
| **P0 — Leak da aka tabbatar a policy** | `class_subjects_select`, `enrollments_select`, `exams_select` suna kan `roles={public}` kuma `qual` ɗinsu ya ƙunshi `(auth.role() = 'anon' OR school_id = ...)`. `levels` kuma yana da policies biyu na anon `SELECT` da `qual=true`. | Anon zai iya karanta rows across all schools i.e. policy scope bypass. `enrollments` na iya bayyana alaƙar ɗalibi da aji/term; `class_subjects` da `exams` suna bayyana bayanan makaranta. `levels` leak ya fi metadata. Cire anonymous-wide branch ko maye gurbinsa da public fields/scoped RPC. RLS tana kunne amma waɗannan policies suna buɗe ta da gangan.
| **P0 — Leak tsakanin authenticated tenants** | `notifications` yana da policy `Authenticated users can read notifications`, `roles={authenticated}`, `cmd=SELECT`, `qual=true`, baya ga scoped `notif_r`. | Policies masu PERMISSIVE suna haɗuwa da OR; saboda haka scoped `notif_r` ba ya ƙuntata wannan. Duk authenticated account na iya karanta duk notifications, har da na wasu schools. Cire ko killace policy ɗin `true` kuma a gwada da account daga makarantu biyu.
| **P0 — Self-promotion na user, an tabbatar da constraint** | `users_self_update` yana ba `authenticated` damar `UPDATE` row da `id=auth.uid()`; `with_check` ɗinsa yana tabbatar da `id` kaɗai. CSV grants ya nuna `authenticated` yana da table-level `UPDATE` a `public.users`. Trigger `_sync_role_into_roles()` yana saka duk `new.role` cikin `roles[]`. Sabon constraint export ya nuna `users_role_check` ya haɗa `saas_owner` cikin allowed roles. | Babu role CHECK da ke hana self-promotion. User zai iya canza nasa `role` zuwa `saas_owner`; trigger ya tabbatar an saka shi cikin `roles[]`; self-update policy check ɗin `id` kaɗai ne. Haka kuma `school_id`/`is_active` ba su da column restriction a grants/policy. Ɗauki wannan a matsayin **critical exploit path** har sai an rufe update path kuma an duba account records. Cire/taƙaita table-level UPDATE ga authenticated users; profile fields kawai su kasance column-granted, privileged role/school changes su bi validated server-side RPC/backend.
| **P0 — SaaS tenant cross-write** | `schools` policy `admin can manage schools` yana da `roles={authenticated}`, `cmd=ALL`, amma `qual` yana duba `role IN ('admin','saas_owner')` kawai—babu school scope. | Admin na kowace makaranta zai iya update/delete/manage rows na wata makaranta (ko sauran tenants), bisa grants. Wannan zai iya canza `plan`, `is_active`, bayanan makaranta ko ownership. Cire policy ɗin ko ƙara `school_id=my_school_id()` ga school admin; bar cross-tenant ga saas_owner kaɗai.
| **P0 — Anon na iya karanta/gyara scratch cards** | `scratch_cards_select` da `scratch_cards_update` suna kan `{public}` kuma `qual` ɗinsu yana da `(auth.role()='anon' OR school match)`. CSV grants ya nuna anon yana da `SELECT` da `UPDATE`. | Anon branch ya zama true ga duk row; GUC-scoped `sc_anon` policy ba ya narrow-guard permissive OR policies. Visitor na iya karanta/edit scratch-card rows a duk schools (misali PIN, `is_used`, `uses_count` idan waɗannan columns suna nan). Cire public policies ɗin; verification/consumption ya kasance a secure RPC mai rate limit da atomic update.
| **P0 — Anon na iya karanta sakamakon ɗalibai** | `results_select` a `{public}` ya haɗa `auth.role()='anon' OR ...`; table ɗin yana da anon `SELECT` grant da RLS a kunne. | Wannan policy yana ba anon damar karanta duk rows na results a duk schools, ya fallasku da grades. GUC-scoped `results_anon` ba ya iyakance wannan saboda permissive OR. Cire anon branch nan take; public result checker ya yi amfani da one-time scoped RPC mai tsananin response minimization.
| **P1 — INSERTs da ba a role-scope ba** | A `cmd=ALL` policies kamar `academic_years_write`, `classes_write`, `combination_subjects_write`, `attendance_write`, `cs_write`, `enrollments_write`, `exams_write`, `fee_types_write`, `grading_write`, `inst_write`, `parent_students_write`, `dash_write`, `families_w`, da `dact_w`, `qual` na iya duba role amma `with_check` yana duba school_id kaɗai. `academic_sessions` da `levels` suna da `{public}` `ALL` policies da school_id kaɗai. | A policy ta `ALL`, `INSERT` yana amfani da `WITH CHECK`; `USING` ba ya tantance izinin insert. Saboda haka ƙananan roles masu authenticated na iya ƙirƙirar records a school ɗinsu fiye da abin da role ɗinsu ya kamata ya iya. `parent_students` na da haɗarin danganta parent da ɗalibi; attendance, fee/grading/exams ma suna da tasirin aiki. Saka role check cikin `WITH CHECK` ga insert, ko ware policies na SELECT/INSERT/UPDATE/DELETE daban-daban.
| **P1 — Financial/PII read scope ya yi faɗi** | `payments_read`, `payroll_select`, `results_authenticated_read/results_read`, `students_read`, `users_school_read`, `parent_students_read`, da `student_applications_staff_select` suna ba da SELECT bisa `school_id` kawai ko kusan haka ga duk authenticated users. `registrar_read` yana buƙatar role ba komai ba ne kawai (non-empty). | RLS yana ware tenant amma ba ya ware roles ko iyaye ga nasu yara. Parent/student ko staff mai role mara dacewa zai iya karanta payroll/payments/results/PII na sauran mutane a cikin makaranta. Raba policies bisa role da dangantakar parent-student, kuma rage fields da endpoint ke mayarwa.
| **P1 — Public application insert ba shi da kariyar DB** | `anon_insert_application` da `student_applications_anon_insert` duka `INSERT` ne ga anon da `with_check=true`. | Duk mai anon API key na iya ƙirƙirar application row kai tsaye ba tare da scratch-card validation ko field/status constraints ba (table grant ɗin anon yana nan). Wannan yana ba da dama ga spam da data-integrity abuse, kuma application status/fields na iya zama arbitrary idan columns ɗin sun yarda. Matsa creation zuwa atomic RPC da ke tabbatar da card, tsara fields da za a karɓa, rate limit, da idempotency.
| **P0 — Mai tsanani** | `client/student-application.html:849` yana ƙirƙirar ref da `Date.now().toString(36)`; `:997–1045` yana buɗe tracking sannan yana gwada hanyoyin karanta application; `supabase/migrations/0002_fix_anon_rls_leaks.sql:54–76` ya ba anon damar kiran tracking RPC; `:70` yana `set_config(..., true)`. | Ref mai sauƙin hasashe na iya ba da damar gano/karanta status ko bayanan sirrin application. `set_config(..., true)` transaction-local ne; PostgREST RPC da SELECT na gaba requests ne daban, don haka scope ɗin ba ya tabbata yana nan lokacin karatun. `open_application_tracking` kuma yana mayar da true/false bisa ko ref ɗin ya wanzu, yana iya taimakawa enumeration. A maye gurbinsa da opaque random token mai babban entropy da RPC ɗaya da ke mayar da ƙaramin public response; kada a dawo da DOB, adireshi, parent phone, blood group ko hoto ga public.
| **P0 — Mai tsanani** | `client/admin/import.html:201` yana sa duk imported student PIN = `1234`; `client/admin/settings.html:725–770` yana karanta/nuna/gyara PIN daga client; `client/portals/student/login.html:280–281` yana rubuta student session a `sessionStorage` *da* `localStorage`; `client/portals/student/layout.js:14–31` yana karɓar session daga localStorage. Login yana kira `verify_student_login` RPC, amma RPC/schema ba sa cikin repo. | PIN na gama-gari da bayyana shi a client yana sauƙaƙa shiga asusun ɗalibai. Ba za a tabbatar da hash/rate-limit na RPC ba saboda SQL ɗinsa babu. Session na ɗalibai yana ci gaba da kasancewa a shared phone kuma yana fallasa bayanai idan na'ura ta ɓace ko mai amfani ya fita bai share komai ba. A samar da PIN na wucin gadi na bazuwar, tilasta canji/OTP ko guardian flow, adana hash a database, saita ƙoƙari/rate limits, da session mai gajeren lokaci a session-only storage.
| **P0 — Mai tsanani** | `client/api/auth.js:198–213` yana hana logout idan offline; `client/sw.js:222–242` yana adana shafukan portal domin offline; `client/js/sync-engine.js:24,300–331` yana amfani da IndexedDB guda ɗaya mai student/results/attendance/payments; `client/js/pwa-v2.1.js:285–300` yana share service-worker portal cache amma ba a ga share IndexedDB ba. | Shared device na iya ci gaba da nuna shafi ko bayanan ɗaliban da suka gabata, ko da an yi logout/mai amfani na gaba ya shiga. Cache ɗin ba shi da encryption, user keying ko tabbataccen purge a canjin account. A tsara offline mode a matsayin threat model: logout na gida ya kulle app nan take, cache ya zama tenant+user-scoped, ya kare/expire, a share IndexedDB da service worker cache, laguna/conflicts-na-write-na-kuɗi a hana su sai an tabbatar.
| **P1 — Mai tsanani** | `server/routes/provisionSchool.js` yana neman auth user ɗin da email ya riga ya kasance sannan yana sa masa sabon `tempPassword`, yana ƙirƙirar school, sannan `users.upsert` yana iya sauya `school_id`; aikin yana yin matakai da dama ba transaction ba. | Za a iya sake saita kalmar sirri ko sake ɗaura account na yanzu ga wata makaranta; gazawa a tsakiyar aiki na iya barin auth user/school ba tare da matching profiles ba, ko application ba a approve ba bayan an ƙirƙiri su. Kada a taɓa reset ɗin user na yanzu a provisioning; a ƙi duplicate ko a yi explicit verified account-linking. A mayar da provisioning transaction/idempotent workflow da compensation, uniqueness constraints, da audit event mai tilas.
| **P1 — Babba** | `server/routes/aiChat.js:11–36` ba ya tabbatar da Bearer token ko user; `server/index.js:73–90` yana da rate limit 100/15 min ga ai amma default in-memory. | Duk mai isa ga endpoint na iya kashe kuɗin Anthropic. IP spoofing/proxy config, scale zuwa instances da restart na share rate limits. A ɗaure AI da login, tenant plan/quota, per-user/per-school throttles, monthly spend cap, timeout, content/input/output ceiling, provider error mapping da persistent rate limit.
| **P1 — Babba** | `client/student-application.html:418` yana saka `school.logo_url` da `school.name` cikin HTML ba tare da escape ba; `:476–499` yana amfani da escaped program fields, amma wannan tsaro ba ya nan ga logo. `client/js/assistant.js:624` yana saka search query cikin HTML; wasu FAQ answers ma suna render a matsayin HTML. | Stored/reflected XSS zai iya gudana ga masu ziyartar public application ko masu portal idan bayanan makaranta/FAQ/search suna da payload. A yi DOM `textContent`/`setAttribute` ko escaping da context ya dace; a saka CSP bayan an kawar da inline handlers/scripts.
| **P1 — Babba** | `supabase/migrations/0002_fix_anon_rls_leaks.sql:94–123` yana ƙirƙirar `SECURITY DEFINER` `stamp_application_details` ga anon; aikin yana sabunta duk pending row da ID, amma ba ya tabbatar da scratch card, ref token, ko ownership. | Idan application UUID ya bayyana, anon zai iya canza ref/programme/photo na application. Idan INSERT public ya dawo da ID ga browser, wannan tabbataccen kofa ce ga mai ƙirƙirar application ya yi update—ba application nasa kawai aka killace a DB ba. Haɗa verify-card, create, stamp da amfani da kati a RPC atomic guda; takaita EXECUTE ga ƙaramin rawar da ake bukata.
| **P1 — Babba** | `client/netlify/edge-functions/*` sun maimaita ayyuka na backend, ana amfani da `Math.random()` wajen temp password a `reset-admin-password.js:167–170` da provision function; `client/netlify.toml` na proxy zuwa Railway. | Hanyoyi biyu na business logic suna da dokoki/cryptography kala duwan kuma suna iya zama stale. Kuskuren routing/secret configuration zai kunna code da ba a gyara ba. Zaɓi backend API guda ɗaya, cire/archived duplicates, yi deployment config mai environment variables, kuma temp secrets su fito daga crypto RNG.
| **P1 — Babba** | `client/netlify.toml` yana sa duk `/*.html` `public, max-age=3600`; private page cache rules suna rufe wasu folders/pages kawai. | Shafukan login, register/reset, ko wasu pages masu sirri da ba su da override za su iya zama a CDN/browser cache. Sanya default `no-store` ga authenticated routes ko global HTML `private, no-store`, sannan cache static assets kawai.
| **P1 — Babba** | `server/index.js:25–33` ya kashe CSP; `:72–91` rate limiting yana local instance; babu validation framework/central error handler/request IDs a server. | Rage kariyar XSS, schema drift, da iya bada sabis; abubuwan da suka faru ba su da isasshen trace. Ƙara CSP nonce/hash bayan cire inline JS, schema validation, request IDs, structured safe logs, timeouts, persistent throttling.
| **P2 — Muhimmanci** | `client/js/config.js:3–5` hardcode production Supabase project/anon key/Railway URL. Anon key na browser ne kuma ba sirri ba ne, amma environment ɗin production yana haɗe da code. | Dev/staging na iya gurbata production data; rotations/deploys sun dogara da commit. Ware staging/prod project da config injected a build/deploy; kada a ɗauki anon key a matsayin kariya—RLS ne kariyar.
| **P2 — Muhimmanci** | `client/README.md` ya ce v4/`SCHEMA_FINAL.sql`, raw folders, `saas-admin/`; app na yanzu yana da `saas-console/`, `portals/`, `js/` da Express backend. `server/DEPLOYMENT.md` ya kuma ce a maye gurbin URL da `REPLACE_WITH_RAILWAY_URL`, duk da cewa config yanzu yana da URL na production. | Sabon engineer/operator zai iya deploy schema/flow da ba ya aiki, ko kuma ya tsallake migration. Rubuta docs guda ɗaya bisa repo na yanzu, migration/runbook, backup/restore da incident instructions.
| **P2 — Muhimmanci** | Akwai `settings.html` da `settings2.html`, client helpers/API guda biyu (`client/js/supabase.js`, `client/api/database.js`), tare da 84 HTML hand-coded pages. Babu frontend package/build/test/CI a repository. | Sauyin authorization, schema ko UI yana bukatar gyara a wurare masu yawa; regression yana da wuya a gano kafin release. A fara da tests da contract/helpers, sannan a haɗa pages/features a hankali, ba sai an yi babban rewrite lokaci guda ba.
| **P2 — Muhimmanci** | `server/routes/resetStaffPassword.js:83` yana aika `err.message` ga client; AI route yana mayar da body/status na provider kai tsaye. | Yana iya bayyana internals/provider messages, kuma response shape ba uniform ba ne. Yi safe API errors da correlation ID; cikakken bayani a server logs kawai.

## Binciken sassa

### Ƙarin hujja: export na grants daga Supabase

An duba CSV da aka turo bayan audit. Ya ƙunshi **1,891 grant rows** a schemas daban-daban; a `public`, `anon` yana da layuka 385 kan **tables/views 55**, tare da `DELETE`, `INSERT`, `SELECT`, `UPDATE`, `TRUNCATE`, `REFERENCES`, da `TRIGGER`. `authenticated` ma yana da irin wannan grants ɗin a waɗannan 55 objects.

Wannan **ba ya tabbatar da cewa anon zai iya karanta ko canza kowane row**: RLS policies ne ke takaita row-level access idan RLS yana kunne, kuma Supabase na iya ba API roles table grants a matsayin default. Amma yana nufin kariyar tenant tana rataye kacokan da RLS; duk wani table da RLS ba ya kunne ko policy ɗinsa ya yi faɗi yana da babban haɗari. `TRUNCATE` ba ya bin RLS, ko da yake wannan grant shi kaɗai ba ya nuna cewa ana iya kiran shi kai tsaye ta Supabase REST API. A rage grants marasa bukata bayan an duba dependencies, amma kada a cire grants yanzu bisa wannan CSV kawai domin hakan na iya karya app.

Abin da ya rage don yanke hukunci shi ne export ɗin RLS-enabled/force-RLS da `pg_policies`, tare da schema dump da function/view definitions. Fara da `public.students`, `student_applications`, `results`, `payments`, `payroll`, `users`, `parent_students`, `scratch_cards`, `saas_audit_log`, da views kamar `classes_with_section` da `v_multi_role_staff`.

Hoton SQL Editor da aka turo daga baya ya nuna query na public tables marasa RLS ya dawo **`0 rows`**. Saboda haka a yanzu mun tabbatar cewa duk public tables/partitions da wannan query ya kama suna da RLS a kunne. Wannan ba ya rufe binciken policies ko public views, amma yana cire zargin cewa akwai ordinary public table da RLS a kashe.

An turo JSON/CSV na `pg_policies` a batches. A cikin su an tabbatar da anonymous-wide SELECT a `class_subjects`, `enrollments`, `exams`, `levels`, `results`, da `scratch_cards`; anonymous-wide UPDATE a `scratch_cards`; cross-tenant authenticated SELECT a `notifications`; self-update na `users`; da policy na `schools` da ke ba kowane school admin cross-tenant write. An kuma tabbatar da public inserts a `student_applications` ba tare da `WITH CHECK` restriction ba. Waɗannan su ne production blockers masu muhimmanci; a gyara su ta migration bayan ajiye baseline da gwada a staging.

An kuma samu column metadata na `payments`, `results`, `schools`, `scratch_cards`, `student_applications`, `students`, da `users`. Wannan ya tabbatar da cewa `scratch_cards.pin` yana plain text tare da `is_used`/`uses_count`; `students` yana da plain `pin`, `result_pin`, `medical_notes`, DOB, guardian/parent contacts; `student_applications` yana da `scratch_card_pin`, `scratch_pin`, DOB, medical notes, parent/guardian data da admission/status fields; `results` yana da `score` da `is_verified`/`verified_by`; kuma `payments` yana da `amount_paid`, `student_id`, `received_by`. Haka kuma trigger export ya nuna kawai `trg_student_applications_updated_at` (timestamp trigger) da `trg_sync_role_into_roles`; na biyun bai hana canjin role ba, yana append role ɗin da aka zaɓa. Wannan ya ƙara tabbatar da self-promotion risk, amma constraints/foreign keys/indexes ba su cikin column export.

Constraint export na baya-bayan nan ya nuna `users_role_check` ya ƙunshi `saas_owner`; wannan ya tabbatar da cewa role allowlist ba ya hana escalation ɗin. A wannan lokaci, self-update policy + table UPDATE grant + sync-role trigger + allowed-role CHECK sun haɗa hanya mai yiwuwa kai tsaye ta ɗaga account zuwa SaaS owner. A duba duk `users` rows da suke da `role='saas_owner'` ko `'saas_owner'=ANY(roles)` kuma a tabbatar kowannensu an ba shi izini.

Sakamakon binciken account na baya-bayan nan ya dawo da **row ɗaya kacal** mai `saas_owner`: UUID `43601100-22a5-4e10-976c-f16a50956851`, `school_id=NULL`, `is_active=true`, kuma `roles=['saas_owner']`. Wannan ya dace da tsarin Platform Owner idan UUID/email ɗin na mai platform ne. Yana rage shakku game da wani *ƙarin* SaaS owner a halin yanzu, amma ba ya tabbatar da asalin Auth account ɗin ko tarihin role changes; a kwatanta UUID ɗin da `auth.users`/account ɗin da mai platform ya ƙirƙira.

Code search ya kuma nuna cewa gyara role/roles da kunna/ kashe staff accounts suna faruwa kai tsaye daga browser: `client/admin/staff.html` yana sabunta `full_name`, `phone`, `role`, `roles`, `is_active`, `must_change_password`; `client/saas-console/users.html` yana canza `is_active`; parent/staff/profile screens kuma suna sabunta profile fields. Saboda haka containment ta `REVOKE UPDATE ON public.users` za ta katse waɗannan admin workflows sai an mayar da sensitive updates zuwa server-only endpoints/RPCs. Wannan karya workflow na ɗan lokaci ce da ya kamata a shirya, amma bai kamata a bar privilege escalation a buɗe domin guje wa ita ba.

## Review na `edutrac-ng-step1.zip`

**Scope:** an duba archive listing da source/config/SQL/test files kai tsaye daga zip; ba a extract/deploy ko gudanar da SQL/test suite ba. Archive ɗin yana ƙara `backend/` (PHP 8.1, no Composer), `supabase/migrations/0003_payment_events.sql`, RLS audit SQL, schema-export shell script, da backend test harness. README ya bayyana cewa wannan yana maye gurbin tsohon Node API, yana kuma barin frontend static.

### Abubuwan da suka yi kyau

- `backend/src/Supabase.php` ya keɓe service-role key a server; `Auth.php` yana tabbatar da Supabase bearer token, active user, roles, da same-school check mai hana `null = null` cross-school pass.
- `Http.php` yana da CORS allowlist, JSON request-size cap, security headers da trusted-proxy opt-in; `HttpClient.php` yana da connection/request timeout kuma ya hana follow-redirects.
- `ProvisionSchool.php` ya gyara tsohon hazard na daura profile da Auth user mai profile, yana amfani da random password, application lock da best-effort rollback.
- `AiChat.php` yanzu yana buƙatar login ta default, ya kayyade per-user rate limit, kuma ya ɗauki model daga server config.
- `PaystackWebhook.php` yana tabbatar da HMAC-SHA512 signature, currency/status, yana tabbatar student/fee type suna makaranta ɗaya, kuma yana da event idempotency table.
- Test harness ya rufe auth/role checks na backend routes da fake upstream, ba tare da buƙatar production Supabase ba. **Ba a gudanar da tests ɗin ba a wannan review.**

### Blockers kafin deploy

| Matsayi | Abin da ke archive | Dalilin / abin da ya kamata a yi |
|---|---|---|
| **P0** | `supabase/migrations/0001_multi_role_support.sql` da `0002_fix_anon_rls_leaks.sql` sun ci gaba; sabon SQL mai tsaro shi ne `0003_payment_events.sql` kawai. | Zip ɗin **bai gyara** anonymous-wide `results_select`/`scratch_cards_*`, cross-tenant `notifications`/`schools`, self-update na `users`, ko sauran policies da muka gano daga live export ba. Kada a ɗauki sabon PHP API ko audit file a matsayin gyaran production RLS. Sai an ƙirƙiri migration da aka gwada don waɗannan policies.
| **P0** | `backend/public/index.php` yana da `/api/me`, provisioning, password reset, AI, lessons, webhook; babu route don update `users.role`, `roles`, `is_active`, ko `must_change_password`. Client admin pages suna ci gaba da update kai tsaye. | Bayan `REVOKE UPDATE` ɗin da aka yi, role edits/account activation da force-password flags za su gaza. Staff editor yana aika profile + role fields a update guda, don haka name/phone edits ɗinsa ma za su gaza gaba ɗaya. A ƙara authorized backend endpoints ko constrained RPCs sannan a canza client callers; kada a dawo da broad table UPDATE.
| **P0** | `supabase/README.md` ya ce `schema/00_schema.sql` “not yet committed”; `scripts/dump-schema.sh` yana dump da `--no-privileges`. | Ba a iya gina database daga zip; grants ba za su shiga baseline dump ba. Wannan yana barin tables, functions, constraints da security privileges ba tare da source-of-truth ba. Kawo audited baseline da ACLs/privileges a cikin Git (bayan secrets/data review), sannan a gwada fresh restore.
| **P1** | `supabase/audit/rls_audit.sql` block 2 yana dawo da **duk** anon/public policies; block 7 yana dawo da duk anon table grants; README dukansu ya ce ya kamata su zama zero. Block 3 na duba `qual` kaɗai, ba `with_check=true` ba; tenant scan yana tambayar policy ta ambaci `school_id` kawai. | Audit script yana da false positives ga policies masu scoped anon read, kuma yana iya miss cross-tenant OR branches, `WITH CHECK`, column grants da role-gated update loopholes. Rework shi ya duba effective permissions a kowane CRUD action, permissive policy OR composition, tenant helper output, column UPDATE privileges, views/functions da explicit allowlist na public operations.
| **P1** | `PaymentEvents` migration ta ƙirƙiri event ledger, amma unique index `(school_id, reference)` a `payments` yana cikin comment/recommendation ne kawai. Webhook yana yin event insert, payment insert, da event update a matakai daban; idan process ya mutu bayan payment insert kafin event status update, duplicate na gaba na iya ganin `received` ya amsa duplicate, ba tare da kammala state ba. | Yi atomic PostgreSQL RPC/transaction don claim event + validate/create payment + mark processed; ƙara unique constraint/index a payments bayan duba duplicates. A yi test na concurrent webhook, crash/retry da idempotency. Ka lura `payload` yana adana cikakken Paystack event mai customer data—sanya retention/minimization policy.
| **P1** | `ProvisionSchool.php` zai sake amfani da Auth account mara `public.users` profile, ya reset masa password, sannan ya dora shi ga school idan email ya dace. Rollback yana delete Auth user ne kawai idan wannan request ne ya ƙirƙire shi. | Ko da ba shi da profile row, Auth account na iya zama na wani da bai tabbatar da mallakar email/account ba. Kada a reset ko reuse pre-existing auth user ta email kawai; a buƙaci invite/recovery flow mai tabbatar da ownership.
| **P1** | `RateLimiter.php` ya ce zai **fail open** idan folder ba writable ba; deployment docs suna bukatar `chmod 775` ga storage folders. Rate limits file-based ne a host ɗaya. | Idan permissions sun lalace, protected AI/reset/provision endpoints suna ci gaba ba tare da throttling ba. Production startup ya kamata ya fail closed ko ya yi persistent central limiter; saka writable/readiness check da alerts. File limiter ba ya raba state idan API ya scale zuwa machines da yawa.
| **P1** | `client/js/config.js` ba ya cikin zip kuma yana gitignored; Netlify static config ba shi da build step da ke samar da shi. | Git-based Netlify deploy daga archive kaɗai zai rasa Supabase/API URLs har sai an inject/samar da config a release. Ƙara safe build-time template step ko documented Netlify deploy injection; kada a saka service key.

### Shawarar yadda za a karɓi Step 1

Yi amfani da zip ɗin a matsayin **backend migration prototype**, ba a matsayin production security patch da za a kwafa kai tsaye ba. Tsarin static frontend + server API yana da kyau kuma ba ya bukatar frontend rewrite. Kafin deploy: (1) gyara live RLS vulnerabilities a migrations; (2) ƙara user-management routes/RPCs da sabunta client; (3) cika schema baseline + grants; (4) inganta atomic/idempotent Paystack processing; (5) tabbatar da config/secrets da backend hosting; (6) gudanar da tests da RLS matrix a staging sannan a shirya rollback.

### Frontend da UX

- Static HTML/vanilla JS ya ba samfur damar gudana a hosting mai sauƙi, amma 84 HTML pages da duplicated helpers sun zama babbar matsalar kula da quality.
- Ana samun feature breadth mai kyau (students/staff/classes, results, fees, admissions, timetable, parent/student/staff/bursary/academic/admin portals, SaaS applications/billing/audit, report cards/transcript/certificate, AI, PWA). Sai dai kasancewar shafi ba ya tabbatar da cikakken workflow, validation, permissions, accessibility ko mobile performance.
- `layout.js`, `sidebar.js`, `supabase.js`, `api/database.js` da manyan page scripts suna maimaita auth, HTML generation da data query. A haɗa ƙa'idojin common components da typed API contracts kafin a ƙara features.
- Gudanar da keyboard/focus, contrast, language (Hausa/English), loading/error/empty states, responsive pages, screen reader labels, da sanitization ya kamata su zama acceptance criteria ga kowane workflow.

### Auth, tenant isolation da data

- Browser yana amfani da Supabase anon key, wanda shi ne abin da aka saba ga Supabase; amincin samfur ya dogara gaba ɗaya da RLS da RPCs. JS role gate ko ɓoye menu ba security boundary ba ne.
- Backend `getAuthUser` ya tabbatar da bearer token, sannan profile ka akanta `users`; `requireRole` na server yana da amfani. Amma route-by-route authorization ba ya maye gurbin tenant-scoped database constraints, kuma service key yana bypass RLS.
- Kowane table mai tenant data yana bukatar `school_id NOT NULL` inda ya dace, composite foreign keys/unique keys da ke ɗaure records da tenant, RLS `USING` da `WITH CHECK`, da gwajin anonymous, teacher, parent, admin, SaaS owner da cross-school calls.
- Parent-child linking, score entry, fee/payment changes, published results, scratch-card use da public admissions su sami RPC/API workflow atomically; kada a dogara da browser wajen yin multi-step updates.
- A ware PII, medical notes, DOB, phone, photos da financial records bisa smallest-necessary responses; a sanya retention/deletion, export, consent da access log.

### Backend da integrations

- Express ya riga ya haɗa Helmet, CORS allowlist, JSON body ceiling da rate limiting—kyakkyawan tushe. Amma `contentSecurityPolicy:false`, in-memory throttles, babu request schema validation, da errors masu fallasa saƙonni suna bukatar gyara.
- AI responses suna dogaro da external APIs ba tare da timeout ko usage ledger ba. A ƙara cancellation/timeout, retries masu iyaka, circuit breaker, per-tenant usage, provider fallback da redaction na PII.
- Reset password da school provisioning suna amfani da service-role; waɗannan su zama narrow admin service functions da audit mai fail-closed. Audit na yanzu a wasu wurare “non-fatal”, wanda bai dace da password/ownership changes ba.
- CORS ba auth ba ne; endpoint na iya kira daga command line. Musamman AI, password reset da provisioning su tabbatar da role, scope, input da quota a server.

### Database, migrations, backup

- `0001_multi_role_support.sql` yana da role switch RPC da `search_path = public`, amma source of truth na table, trigger/RLS/grants/JWT hook ba ya nan. A duba cewa migration ya hana kiran role switch da ƙara role ga kansa ta wata hanya.
- `0002_fix_anon_rls_leaks.sql` yana gyara policies da aka sani, amma PostgreSQL permissive policies suna haɗuwa da OR; cire wasu policy names ba ya tabbatar cewa babu wani policy/grant da ya bar damar shiga. A samu `pg_policies`, grants, function definitions, storage policies da JWT hook na live project, a adana su a matsayin versioned migration.
- `app.school_id` custom GUC ba ya zama tenant identity mai aminci idan kowane client zai iya saita shi. Kada a ba raw client hanyar dogaro da wannan setting; identity ta fito daga verified JWT/auth.uid ko backend function da ke tantance token.
- Babu schema da ke nuna constraints, indexes, partitioning, audit retention, `updated_at` triggers ko migration runner. Offline sync yana tambayar `updated_at`; babu tabbataccen field/trigger a repo.
- Kafin SaaS: automated encrypted backups, PITR, gwajin restore, retention policy, data export/delete, migration rollback plan, staging copy da query/index performance baselines.

### PWA/offline

- Service worker yana pre-cache shell, CDN da portal HTML. Supabase requests na network-only ne, taasiri mai kyau ga API calls; amma portal HTML iyo IndexedDB data har yanzu suna buƙatar user/tenant scoping da logout purge.
- Sync engine ya ce “last-write-wins” kuma yana retry payments/results/attendance; checksums ba su hana mai amfani gyara browser data ba—checksum ɗin yana nan a client. Server ya sake tabbatar da constraints, permission, idempotency key da version/conflict.
- Kada a nuna alamar “synced” ga aikin da ya kasa. Kowane failed write ya sami conflict queue, idempotency da hanyar user ya warware; duplicate payment/result na iya zama matsalar kuɗi/ilimi.

### Deploy, aiki da kula da samfur

- Netlify static frontend + Railway Express backend + Supabase yana da sauƙin farawa, amma repo ba shi da CI, preview deploy, staged migrations ko environment matrix.
- `health` endpoint yana tabbatar da app ya tashi kawai; ba ya gwada database/auth/provider readiness. Ƙara liveness/readiness, uptime/latency/error metrics, alerting, sanitized audit log, trace ID da on-call runbook.
- A sa limits da alarms ga storage, AI usage, SMS/WhatsApp providers, egress da database connections; a gabatar da customer support/SLA, subscription entitlements, invoices, tenant suspension/reactivation, trial, data export da cancel workflow.
- Competitive school SaaS ya kamata ya nuna uptime, imports/exports, Nigerian calendar/grading configurability, payment reconciliation, parent communications, permission clarity, onboarding/self-serve, support response, mobile data efficiency da localization; waɗannan ba za a tabbatar da su daga screenshots/features list kaɗai ba.

## Roadmap mai matakai

### Mataki 0 — Tabbatar da yanayin live da rage haɗari (kafin sababbin tenants)

1. Daskare sababbin school provisioning har sai an duba live Supabase policies, grants, functions, buckets, JWT hook da auth config.
2. Export schema daga production, kwatanta shi da duk queries/RPCs; saka canonical migrations da seed data a repo, sannan samar da repeatable local/staging setup.
3. Gwada anonymous dump na duk tables da Storage; gwada cross-tenant read/write da teacher/parent/student role escalation. Gyara duk wani leak da aka tabbatar.
4. Rufe/refactor public student application tracking, rate-limit forms, samar da opaque random refs, rage response zuwa status/reference kaɗai, da ƙaura zuwa atomic DB function.
5. Cire `1234` import default; invalid/force-reset duk tsoffin predictable PINs; cire student `localStorage` session; sa logout ya kulle offline da share local records/cache.
6. Gyara provisioning duplicate-email path da safe password reset; yi amfani da crypto RNG, no credential returned via ordinary JSON idan za a iya aika one-time secure invite.
7. Kulle `/api/ai-chat` da auth/quota ko kashe shi ga visitor har sai akwai spending controls. Tabbatar da rate limiter baya amincewa da client-controlled IP headers.
8. Saka `no-store` ga duk private HTML/API, gyara XSS inputs, saita CSP a hankali bayan ƙididdige inline scripts.

**Fita daga Mataki 0 idan:** an sami schema snapshot da migration path; gwajin anon da cross-tenant ya wuce ba tare da leak ba; provisioning/password workflows suna transactional/idempotent; logout/cache tests sun tabbatar da share bayanai.

### Mataki 1 — Tushen inganci da siffar release (makonni 2–4 na aikin engineering)

1. Ƙara test tooling: unit tests na calculations, API integration tests, Playwright smoke tests na login/admission/results/fees, da Supabase RLS tests ga kowane role.
2. Ƙara CI don lint/format, secret scan, dependency audit, SQL migration validation, tests da preview deploy. Babu production deploy idan critical checks sun gaza.
3. Ƙara request validation (Zod ko makamancin haka), central safe error handler, request IDs, timeouts, persistent rate limiting, logs ba tare da PII ba, da readiness checks.
4. Sanya staging Supabase/AI provider da test tenants daban da production; secrets a managed environment variables, rotation da ownership mai takaita.
5. Ƙirƙiri threat model/data inventory: yara, hotuna, lafiya, attendance, results, iyaye, payments, auth, exports, logs, local caches, retention da breach response.
6. Sabunta README/deployment runbooks daga tsarin da yake yanzu; share umarnin da ke nuni ga fayiloli/routes da babu su.

### Mataki 2 — Amincin product da daidaiton workflows (makonni 4–8)

1. Tsara schema mai cikakken tenant key, foreign keys/constraints/indexes, RLS a duk tables, private Storage buckets signed URLs, secure RPC boundaries da immutable sensitive audit log.
2. Mayar da admissions, scratch card consumption, fee invoicing/payment recording, result submission/approval/publication, role switching da provisioning zuwa atomic workflows.
3. Ƙara authorization matrix mai rubuce-rubuce ga SaaS owner, school admin, bursar, academic officer, teacher, parent, student; gwada kowane action a backend/RLS.
4. Ƙara authentication mai ƙarfi ga staff/admin, recovery flow mai iyaka, MFA ga SaaS owner/admin, short sessions, student/parent access mai dacewa da shared devices.
5. AI usage quotas, per-school plans, feature entitlements, provider timeouts, PII minimization da logs masu nuna kuɗin usage.
6. Bincika payment provider integration, webhook signatures, reconciliation/idempotency; payment records kada a yarda a yi update kai tsaye ba tare da audit ba.

### Mataki 3 — Tsarin kula da samfur da gogewar mai amfani (makonni 8–12)

1. Cire kwafi (`settings/settings2`, edge functions/backend duplicates, auth/database helper duplicates); zaɓi frontend architecture mai components da shared validation, a migrate a hankali.
2. Ƙara accessibility, Hausa/English copy, low-bandwidth/mobile performance, error recovery, bulk import preview/rollback, onboarding, exports da in-app support.
3. Sake tsara offline sync bisa server versions, idempotency, conflict resolution da per-device encrypted/local access; idan ba a iya tabbatar da shared-device safety ba, kashe offline PII cache.
4. Sanya observability: SLO (availability, login, result publish, fee posting), dashboards, alerts, incident log, backup restore drills, feature flags da staged rollout.
5. Gwajin UX da makarantu daban-daban: primary/secondary, Islamic, tertiary, vocational; tabbatar da grading/calendar/term/GPA/receipt/certificate rules ba sa ɗauka kowa iri ɗaya ba.

### Mataki 4 — Kasuwanci da scale

1. Kammala subscription lifecycle: trial, plan entitlements, usage metering, upgrade/downgrade, invoice/receipt, arrears/grace/suspension, cancellation da data export.
2. Multi-region/latency, DB connection pooling, pagination/index review, async job queue ga SMS/WhatsApp/AI/import/export da retry/dead-letter queues.
3. Customer support operations, SLA/status page, tenant onboarding, import concierge, admin audit report, self-service security settings da privacy requests.
4. External penetration test da data protection review; gyara findings kafin marketing a matsayin “enterprise-ready”.

## Abubuwan da za a tabbatar da su da masu aikin samfur

- Wane schema/RLS ne yake live a project `nbgdjwuoiglkrmdeezsk`, kuma an yi amfani da `0002` ne? A kwatanta migration ledger da repo.
- Shin ana amfani da Netlify Edge Functions ɗin da ke `client/netlify/edge-functions/`, ko Railway Express ne kawai? A cire ɗaya bayan tabbatar da traffic.
- Wane payment provider/SMS/WhatsApp provider ne ake amfani da shi, kuma ina webhook/secrets/transaction reconciliation?
- Menene data retention, parental consent, student data deletion/export da incident-response commitments?
- Wadanne features ne aka tabbatar da su a makaranta ta gaske, kuma wane SLA/plan/pricing/entitlement ne ake sayarwa?

## Shawarar ƙarshe

A ɗauki EduTrac NG a matsayin **MVP mai faɗin fasali da ke buƙatar security/data-integrity hardening kafin a yi masa scale ko a ɗauke shi production-grade SaaS**. Fara da tabbatar da live schema/RLS da gyaran public admissions, PIN/student sessions/offline cache, provisioning da AI spend. Bayan waɗannan, kafa automated security/regression tests da operational safeguards; sai a ci gaba da product polish da scale.
