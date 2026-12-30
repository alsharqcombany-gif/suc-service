# SUC Services

> **Private and proprietary. All rights reserved.** This project belongs to SUC (شركة الشرق المتحدة لتأجير السيارات). Nobody may use, copy, modify, share or publish this code, in any form, without the company's prior written permission. See [LICENSE](LICENSE).
>
> **مشروع خاص، جميع الحقوق محفوظة.** هذا المشروع ملك لشركة الشرق المتحدة لتأجير السيارات (SUC). لا يُصرَّح لأي شخص أو جهة باستخدام الكود أو نسخه أو تعديله أو مشاركته أو نشره بأي شكل من الأشكال دون إذن كتابي مسبق من الشركة. التفاصيل في ملف [LICENSE](LICENSE).

SUC Services is the company's internal system for running vehicle maintenance and daily operations across its branches: maintenance cards and workshops, worker tasks, trips and live tracking, drivers, evaluations, money records, inventory, notifications and internal messages. It works in Arabic, English, Hindi and Urdu, on phones and computers, and field staff can keep working without a connection.

**Built with** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, and Supabase (Postgres, Auth, Storage, Realtime). Hosted on Vercel.

## Contents

- [Requirements](#requirements) · [Run locally](#run-locally) · [Project structure](#project-structure) · [CI/CD](#cicd)
- [Environment variables](#environment-variables) · [Supabase setup](#supabase-setup)
- [Registration](#registration-approval-based) · [Developer provisioning](#developer-provisioning) · [Roles](#roles)
- [Routes](#routes) · [Authentication architecture](#authentication-architecture)
- [Operations](#operations) · [Other notes](#other-notes) · [License](#license)

## Requirements

- Node.js 20.9 or newer
- npm
- A Supabase project (database, sign-in, file storage and live updates)

## Run locally

```bash
npm install
cp .env.example .env.local   # then fill in the values described below
npm run dev                  # http://localhost:3000
```

Other commands, run from this directory:

```bash
npm run lint
npm run typecheck   # next typegen (route and image types) + tsc
npm test            # unit tests
npm run verify      # lint + typecheck + tests: the same gate CI and Vercel run
npm run build
npm run start
```

`next-env.d.ts` and `.next/` are generated and git-ignored. On a fresh checkout run `npm run typecheck` (or `npm run build`) before calling `tsc` directly; otherwise `PageProps`, `LayoutProps` and `*.png` imports are reported as missing.

`NEXT_PUBLIC_*` values are inlined into the browser bundle at build time, so set them before `npm run build` for a deployable build. The build itself works without them. Every request needs them: the proxy refreshes the Supabase session on each request and stops with a clear error if the variables are missing.

## Project structure

```text
src/app/          Pages and API routes (internal route tree under [locale]/)
src/components/   Interface components, grouped by area
src/features/     Business rules and server code, one folder per area
src/i18n/         Languages and translated texts (ar, en, hi, ur)
src/lib/          Shared definitions, including the roles and the Supabase clients
src/proxy.ts      Session refresh, clean URLs and the sign-in gate
supabase/migrations/  Database changes, applied in order
scripts/          Account provisioning, backups, text recognition files
docs/             Operations runbooks and the offline-work report
public/           Icons, flags, offline page and service worker
vendor/           Copies of the shared design system (see vendor/README.md)
```

## CI/CD

GitHub Actions runs `npm ci`, `npm audit --omit=dev --audit-level=high`, lint, the type check (`npm run typecheck`), the unit tests, and a production build for pull requests and pushes to `main` (`.github/workflows/ci-cd.yml`). The checks use Node.js 22 and need no application secrets. You can also run the workflow manually from GitHub Actions on `main`.

**Vercel cannot deploy unverified code:** `vercel.json` sets the build command to `npm run vercel-build` (`verify`, then `next build`), so a commit that fails lint, types or tests produces no deployment, whether it arrives through the Git integration or the deploy hook. Make sure the Vercel project settings do not override the build command.

After those checks pass on `main`, the workflow sends a `POST` to the repository secret `DEPLOY_HOOK_URL`. Add the deployment provider's production deploy hook URL as that secret to enable automatic deployment. Until it is configured, CI still runs and the deployment job reports that deployment was skipped. Configure the app's production environment variables (`NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, plus any server-only values the deployment needs) in the hosting provider. Supabase production settings and the deploy hook itself are configured outside this repository and must be checked there.

## Environment variables

| Variable | Where to find it | Exposure |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase dashboard → Project Settings → Data API (`https://<ref>.supabase.co`) | Public |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Project Settings → API Keys → publishable key (`sb_publishable_…`), or the legacy `anon` key | Public (protected by RLS) |
| `SUPABASE_SECRET_KEY` | Project Settings → API Keys → Secret keys (`sb_secret_…`) | **Server-only.** Used by the server for all data access after it authorizes the user, and by the provisioning and backup scripts |
| `ADMIN_EMAIL` | Email of the single Admin account ("Ali") | Server-only, used by `npm run create-admin` |
| `DEVELOPER_EMAIL` | Email of the single Developer account | **Server-only.** Used by `npm run create-developer`, and by the server to decide which account may hold the Developer role. Leave it empty to disable the role. |
| `AUDIT_INTEGRITY_KEY` | Random secret key for HMAC-SHA-256 audit record hashes | **Server-only.** Optional but recommended; keep stable and outside the database |
| `AUDIT_FINGERPRINT_KEY` | Random secret key for failed-login identifier fingerprints | **Server-only.** Optional; without it, attempted identifiers are omitted from audit records |
| `SUPABASE_ACCESS_TOKEN` | Supabase dashboard → Account → Access Tokens. A scoped token (`sbp_fc…`) with only **Project settings: Read only** (this project) and **Organization settings: Read only** | **Server-only.** Optional. The Developer page reads the real plan and its limits from Supabase with it. Never use a token with full access |
| `SUPABASE_PLAN` | `free` (default) or `pro` | Server-only. Used only while the plan cannot be read from Supabase; the Developer page then says so |
| `CRON_SECRET` | Random secret of at least 16 characters (`openssl rand -hex 32`) | **Server-only.** Lets Vercel Cron run the daily jobs. Empty: they are all off |
| `IMAGE_RETENTION_ENABLED`, `VOICE_RETENTION_ENABLED`, `ACCOUNT_ERASURE_ENABLED` | Only the exact word `true` turns one on | **Server-only.** Permanent deletion of old photos, old recordings and closed accounts. Off by default; read `docs/operations/DATA-RETENTION.md` first |
| `GOOGLE_TRANSLATE_API_KEY` | Google Cloud key restricted to the Cloud Translation API | **Server-only.** Optional. Empty: nothing is sent to Google and texts are shown as typed |
| `OFFLINE_MODE` | `off` (default), `on`, a list of roles (`worker,driver`), or `drain` | **Server-only.** Work without a connection, see `docs/offline/02-REPORT.md` |
| `TRUSTED_PROXY_COUNT` | Number of reverse proxies in front of the app | **Server-only.** While it is empty or 0, no IP address is recorded and the per-IP registration limit is not applied |
| `BACKUP_GPG_RECIPIENT` | GPG public key id | Local backup script only (`.env.local` of the backup machine). Encrypts each verified backup; keep the private key elsewhere |
| `BACKUP_ALERT_WEBHOOK_URL` | A chat/incident webhook | Local backup script only. Receives a message when a backup fails |

`.env.example` explains each variable of the app in more detail. Once the Developer uses a switch on the Settings page, that switch wins over its variable.

The secret key is read only in `src/lib/supabase/admin.ts` (marked `server-only`) and in the provisioning scripts (`scripts/`). Never put it in a `NEXT_PUBLIC_` variable: those are shipped to the browser. `src/lib/supabase/env.ts` refuses to start if it detects a secret or service-role key in the public variable. `.env.local` is git-ignored; only `.env.example` is committed.

## Supabase setup

1. Create a project (or reuse one) and copy the URL and publishable key into `.env.local`.
2. **Authentication → Sign In / Providers**: keep Email enabled. Leave **"Allow new users to sign up" turned off**; accounts are created by the server only when the Admin approves a request, so the public signup endpoint is not needed.
3. **Authentication → URL Configuration**: set *Site URL* to the deployed origin (`http://localhost:3000` for local work), and add `http://localhost:3000/auth/confirm` (and each deployed origin's `/auth/confirm`) to *Redirect URLs*.
4. **Password reset emails are not used.** The only way to a new password is a one-time code from an Admin or the Developer (Notifications › account requests), so no SMTP or email template is needed for it.
5. **Create the single Admin** ("Ali") with `npm run create-admin`. It needs `SUPABASE_SECRET_KEY` and `ADMIN_EMAIL` in `.env.local`. It refuses if an Admin already exists or the email is taken. It generates a strong random password and writes it **only** to `.admin-credentials.local` (owner-only, git-ignored, never printed). Move the password to a password manager and delete the file.
6. **Create the single Developer** (system developer and technical support) with `npm run create-developer`. See [Developer provisioning](#developer-provisioning).
7. **Other users** register through the approval-based flow described in [Registration](#registration-approval-based). No account exists until the Admin approves a request.

## Registration (approval-based)

Admin approval is the **only** gate. There is no email, SMS, or OTP verification, and no Supabase Auth user exists before approval.

1. **Request** (`/{locale}/register`): full name, **one contact field** (an email address or a mobile number, required, format-checked; contact details only; Saudi local numbers such as `05XXXXXXXX` are stored as `+9665XXXXXXXX`; Egyptian mobiles `01[0125]XXXXXXXX`, for the temporary Egypt test region, as `+201…`; sign-in accepts the same local forms), a password with confirmation (8–72 bytes), and a requested role (informational; Admin, Developer and Car Wash can't be requested). The **username / employee ID is assigned by the system**: the database gives each stored request the next ID from `registration_employee_id_seq` (`emp1001`, `emp1002`, …; never reused), and the confirmation page shows it. The server validates everything again, applies rate limits (5 per IP, 3 per email, 3 per phone per hour), and stores a `pending` row in `public.registration_requests` with a **bcrypt hash** (cost 12) of the password. The password itself is never stored or logged. An email or phone that already has an account or an open request gets the same "sent for review" page (without an ID), so the form doesn't reveal it.
2. **Admin review** (Notifications → account requests, and `/{locale}/admin/registration-requests`): shows name, username, contact, requested role, and date. Requires `accounts:review` (Admin; Developer for support), checked in the page, the data loader, and each action.
   - **Approve**: the Admin confirms or changes the role (any role except Admin and Developer; Car Wash can only be given here). The request is atomically claimed (`UPDATE … WHERE status = 'pending'`), so concurrent decisions can't both proceed. The Auth user is created from the stored hash (`password_hash`), confirmed, with `app_metadata: { role, status: "active", username, contact_phone }`. The row, including the hash, is then deleted. If creation fails, the request goes back to `pending`.
   - **Reject**: the row (all personal data and the hash) is deleted permanently. No account ever existed.
   - Both are audited (`approval.approved` / `approval.rejected`) with ids, reviewer, and role only.
3. **Sign-in** (`/{locale}/login`): one field accepting a **username, email, or mobile number**. The server resolves it to the account's Auth email with the `service_role`-only function `account_login_email`, then signs in with the password. Supabase Phone Auth (and an SMS provider) is not used. Accounts registered without an email get an internal Auth address `<username>@accounts.suc-services.invalid`; it is never shown or emailed (password reset by email isn't available for them). An applicant whose request is still open and who types the right password is told it is under review.

### Setup

- **Apply the migrations** in `supabase/migrations/` in order (SQL editor or `supabase db push`). Migration `20261206280000_audit_events.sql` creates the server-only audit table, locks it against edits, and schedules a daily 90-day retention purge with Supabase Cron. Apply it before deploying the matching app code: production sign-in is denied if its required success event cannot be stored.

Sign-in is throttled to 10 attempts per 15 minutes per identifier (a phone counts in its E.164 form, whatever format is typed) and per account (its username, email and phone share one allowance). If the counter cannot be checked, sign-in is refused (fails closed). Wrong password and unknown account get the same message.

Code: `src/features/registration/` (`model.ts` rules, `service.ts` workflow, `supabase.ts` adapters, `server.ts` wiring, `actions.ts` server actions, `registration.test.ts` tests).

## Developer provisioning

Developer is a protected system-level role for the system developer and technical support. Exactly one account may hold it. It can't be requested at `/register`, approved by Admin, or assigned from the app.

1. In `.env.local`, set `DEVELOPER_EMAIL` to the developer's email address. It must differ from `ADMIN_EMAIL` and must not belong to an existing account. `SUPABASE_SECRET_KEY` must also be set.
2. Run `npm run create-developer`. The script:
   - refuses if a Developer account already exists, if the email already has an account (no promotion of existing accounts), or if the email equals `ADMIN_EMAIL`;
   - creates the account with `app_metadata: { role: "developer" }` and a confirmed email;
   - generates a 28-character random password and writes it **only** to `.developer-credentials.local` (mode 600, git-ignored, never printed). The script refuses to overwrite an existing credentials file.
3. Move the password to a password manager and delete `.developer-credentials.local`.
4. Set the same `DEVELOPER_EMAIL` wherever the app runs. The server honors `role: "developer"` only for the account with this email. Without it, the Developer can't sign in to any page (fail closed).
5. When the proposed RLS in `db/proposed/0002_developer_role_rls.postgres.sql` is applied, also set `app.developer_user_id` to the id the script printed.

Developer permissions are listed in `DEVELOPER_PERMISSIONS` (`src/features/auth/permissions.ts`). The Developer opens the system console, the field and Applications dashboards, and the pages marked below, but not the pages about vehicles, branches and reports. Field operations are read-only for this role: the server refuses its writes. Each authorization the Developer passes, and each Developer sign-in, is recorded in the audit log (`public.audit_events`; see `src/features/auth/developer-activity.ts`).

## Routes

URLs are clean: no locale and no role segment. `http://localhost:3000/` is the single entry point and shows the signed-in user's own dashboard. `src/proxy.ts` rewrites each clean URL to the internal route tree under `src/app/[locale]/…` (mapping in `src/features/auth/clean-routes.ts`):

- **Language**: the `suc-locale` cookie (set by the language picker), else the browser's `Accept-Language`, else Arabic. Supported: `ar`, `en`, `hi`, `ur`.
- **Role**: a section path such as `/trips` is served from the signed-in role's own pages (Admin → `admin/trips`, Follow-up → `followup/trips`, Applications → `applications/trips`, Maintenance Supervisor → `supervisor/trips`). This mapping only chooses the page; every page and action still authorizes on the server.
- **Legacy URLs**: locale- or role-prefixed URLs (`/ar`, `/ar/roles/followup`, `/en/admin/trips`, `/admin/branches`) redirect to their clean form and save the language they named.
- **Typed addresses** (user decision 2026-12-08): pages open from inside the app only. A URL typed, pasted, or opened from a bookmark (the browser marks it `Sec-Fetch-Site: none`) opens only `/`, `/account/profile`, and `/reset-password`; any other page goes to `/` when signed in, or to `/login` without `next` when signed out, and a typed `next` is dropped. In-app links, refresh, and back/forward are unaffected. Signed-in users with a role are sent from `/start`, `/login`, `/register`, `/register/pending`, and `/forgot-password` to `/`. This is a navigation rule, not access control; browsers without Fetch Metadata are not restricted.

| Clean URL | Access |
|---|---|
| `/` | Signed-in user's own dashboard: Admin, Follow-up, Maintenance Supervisor, Worker, Driver, Car Wash, Applications Department, or the Developer console. Signed out → `/start` (first visit) or `/login` |
| `/start`, `/login`, `/register`, `/register/pending`, `/forgot-password`, `/reset-password` | Public sign-in, registration, and password pages |
| `/account/profile` | Signed-in account with an approved role |
| `/account/settings` | Admin |
| `/account/sync` | Signed-in account: work kept on the device and not sent yet |
| `/notifications` | Admin: account requests and notification center. Developer: notifications about the system itself. Every other role: its own notifications |
| `/branches`, `/reports` | Admin |
| `/vault` | Admin (and Developer) |
| `/excellence` | Admin: all evaluations. Worker: own evaluation |
| `/trips`, `/trips/{id}`, `/trips/{id}/history` | Admin (and Developer): all trips. Applications: Drivers' trips. Follow-up: Supervisors' and Workers' trips. Supervisor, Worker, Driver: own trips (`/trips` only) |
| `/drivers` | Applications Department (Developer can open) |
| `/saved` | Admin, Follow-up |
| `/communications`, `/support` | The role's own page |
| `/work` | Worker (own tasks and trips in one list; `/trips` leads here), Car Wash (tasks) |
| `/vehicles`, `/vehicles/{id}`, `/cards/{id}`, `/maintenance-centers`, `/worker-evaluation` | Follow-up |
| `/maintenance-cards`, `/workshops` (and `/{id}`), `/bank-account`, `/inventory` | Maintenance Supervisor |
| `/users`, `/activity`, `/tables`, `/settings` | Developer console only (`/notifications` too, for the Developer: the system's own problems and events, see [Operations](#operations)). The Developer's `/settings` holds the system's switches (maintenance, registration, messages, translation, offline work, permanent deletions), runs the daily jobs on request, and names the variables that are missing; values are never shown. Needs migration `20261228210000_system_controls.sql`; a switch that has been used wins over its variable. The Developer `/` includes **System health** (see [Operations](#operations)) |
| `/dashboards/{worker\|driver\|carwash\|applications}` | Developer only: open one of these roles' dashboards. Everyone else is sent to `/` |
| `/auth/confirm` | Completes invitation links (`token_hash`); a password recovery link opens nothing and leads to `/forgot-password` |
| `GET /api/auth/session` | Current user `{ id, email, role, permissions }`; 401 signed out, 403 no role |

## Authentication architecture

```text
src/lib/supabase/
  env.ts            Public config validation; rejects secret keys
  cookie-policy.ts  "Remember me": session cookies vs. persistent cookies
  server.ts         Server client (Server Components, Actions, Route Handlers)
  client.ts         Browser client (background token refresh only)
  proxy.ts          Per-request session refresh used by src/proxy.ts
src/features/auth/
  permissions.ts    Central role → permission map; role from app_metadata
  session.ts        Server-only DAL: getCurrentUser, getCurrentRole, authorize,
                    requireUser (pages), authorizeRequest (route handlers → 401/403)
  actions.ts        Server Actions: signIn, signOut, requestPasswordReset, updatePassword
  routes.ts         Public paths, role home paths, safe `next` redirects
  errors.ts         Provider error → localized message code; input validation
src/proxy.ts        Session refresh → locale redirect → optimistic sign-in gate
```

- **Sessions** are stored in Supabase's cookies by `@supabase/ssr`. The proxy calls `getClaims()` on every request, which verifies the JWT and refreshes it shortly before it expires. Open dashboard tabs also refresh in the background and are sent to login when the session ends.
- **Remember me** keeps the session for up to 400 days. Without it, the auth cookies become browser-session cookies, and token refreshes keep that choice.
- **Expired sessions**: if a request carries auth cookies that can no longer be refreshed, the stale cookies are cleared and the user lands on login with a "session expired" message and a safe return path.
- **Authorization is enforced on the server.** The proxy only redirects signed-out users. Every protected page calls `requireUser()`, which validates the user with Supabase Auth (`getUser()`) and checks a permission. Server Actions use `authorize()` and route handlers use `authorizeRequest()`. Client code only receives a user's permission list for display, and hiding navigation is not a security control.
- **Data access** is server-side: the browser never queries tables. Server code reads with the service role (`src/lib/supabase/admin.ts`) after authorizing in TypeScript; tables have RLS enabled and no grants to `anon`/`authenticated` except where the browser needs them (Realtime topics). Account lists come from the `service_role`-only RPC `account_directory` (slim metadata, paged), not from `auth.admin.listUsers`. PostgREST returns at most 1000 rows per request: read larger sets with `readAll()` (`src/lib/supabase/read-all.ts`).
- **Display names** come from `app_metadata.full_name` (set by the server), never from user-editable `user_metadata` alone (`src/features/auth/display-name.ts`).
- **Roles** are read only from `app_metadata.role`, which users cannot change. A registration request never touches Auth; Admin approval creates the account with the chosen `role`. `user_metadata` is user-editable and is never used for authorization. Future RLS policies should use the same claim: `(auth.jwt() -> 'app_metadata' ->> 'role')`.
- **Errors** are mapped to generic, localized messages. Wrong email and wrong password show the same message.

## Roles

Seven business roles plus the protected Developer system role (`src/lib/roles.ts`):

| Role | `app_metadata.role` |
|---|---|
| Admin | `admin` |
| Follow-up Department | `followup` |
| Maintenance Supervisor | `supervisor` |
| Worker | `worker` |
| Driver | `driver` |
| Car Wash (assigned by the Admin only) | `carwash` |
| Applications Department | `applications` |
| Developer (protected, one account) | `developer`, honored only for the `DEVELOPER_EMAIL` account |

The permissions of each role are defined in one place, `ROLE_PERMISSIONS` in `src/features/auth/permissions.ts`. Change access there only; never compare role names in pages or components. Operational users are isolated by branch (`app_metadata.branch_id`), checked on the server for every read and write.

## Operations

Runbooks are in `docs/operations/`:

| Document | Contents |
|---|---|
| `BACKUP-AND-RECOVERY.md` | Backup layers, RPO/RTO, recovery procedures, restore-test log |
| `DATA-RETENTION.md` | What is deleted when, and what still needs a retention decision |
| `LOAD-TEST-PLAN.md` | Staging load-test plan (50/100/300 users); not yet executed |
| `storage-orphans.sql` | Read-only report of Storage files without a database row |

**Scheduled database jobs** (`pg_cron`, defined in `supabase/migrations/`):

| Job (UTC) | Does |
|---|---|
| `suc-delay-monitor` every minute | Detects maintenance and road delays |
| `suc-task-offers` every minute | Moves on task offers nobody answered and tasks waiting for a shift |
| `suc-task-time` every minute | Applies the time limit of tasks |
| `suc-trip-monitor` every minute | Ends trips still open after 5 hours, at their 5-hour mark |
| `suc-system-beat` every 5 minutes | Notices stopped servers and paused jobs, see *Developer notifications* below |
| `suc-vehicle-service` every 15 minutes | Sends vehicle service reminders |
| `suc-gps-retention` 02:45 | Deletes raw GPS points and tracking events older than `retention_settings.gps_history` (30 days), in batches, with a run log in `maintenance_job_runs`. Trips are never deleted; their movement history says the detailed route expired |
| `suc-audit-retention` 03:00 | Audit events older than 90 days |
| `suc-registration-handoff-retention` 03:15 | Expired registration hand-offs |
| `suc-offline-operations-retention` 03:25 | Records of operations sent by offline devices, after 120 days |
| `suc-cron-log-retention` 03:30 | `cron.job_run_details` older than 7 days |
| `suc-metric-snapshot` 00:05 | Daily database and Storage size snapshot (growth) |

**Daily jobs on Vercel** (`vercel.json`, UTC; they need `CRON_SECRET`): file retention 04:15, account erasure 04:45, translations 05:15.

**Backups**
- `node scripts/backup/export-data.mjs --storage` exports every table, Auth account metadata and a Storage mirror to `~/suc-backups`. It verifies counts and checksums, allows one run at a time, keeps 14 runs, and records each run in the database (`record_backup_run`).
- To run it daily, install the systemd user timer from `scripts/backup/systemd/` (instructions in the backup document).
- `.github/workflows/db-backup.yml` makes an encrypted `pg_dump` once its secrets (`SUPABASE_DB_URL`, `BACKUP_AGE_RECIPIENT`) are set.
- Never commit backups: the repository must not contain personal data.

**Monitoring:** the Developer dashboard's *System health* panel (`developer_system_metrics()`, refreshed every 60 s) shows:
- Database round trip, database and Storage size against the plan, and connections.
- Scheduled jobs and the delay monitor.
- GPS retention and backup age.
- Open trips older than 12 h, the largest tables, Storage per bucket, and daily growth.

**Developer notifications** (`/notifications` for the Developer, 2026-12-28; migration `20261228200000_system_events.sql`): problems of the system and what happened to it, never trips, vehicles, tasks or delays.

- The live app (`VERCEL_ENV=production` only, so a local copy never reports) runs the same health checks at most every 5 minutes while anyone has the app open, and keeps the result in `system_events`. A momentary yellow figure (response time, processor, memory, connections) is told only when a second check finds it again; a red one at once. A solved problem moves to the history by itself.
- `src/instrumentation.ts` records a page or request that failed: route pattern, error name and Vercel `digest` only. It closes after 24 hours without a repeat.
- The database job `suc-system-beat` (every 5 minutes) notices that the server stopped or restarted, that the automatic jobs paused, and sign-in attempts blocked by the attempt limit. History is kept for 90 days.
- Nothing is recorded while the database is down; the stop is told once it is back. Processor and memory are not looked at while nobody has the app open.

A check that cannot be verified shows *Unknown*, never *Healthy*. When live data cannot be read, the panel shows *Disconnected* with the last snapshot this browser received. Egress and API p95/p99 are not available inside the app (Supabase Usage page / Vercel Speed Insights).

**Open trips**: a trip open for more than 3 hours is listed on the Trips page, where the Follow-up or Applications Department can end it. After 5 hours the database ends it by itself (`suc-trip-monitor`).

## Other notes

Locale strings live in `src/i18n/messages/`, with server-only dictionary loading in `src/i18n/`. Reuse the SUC Services logo with `SUCServiceLogo` from `src/components/branding/suc-service-logo.tsx`. Server-only audit logging lives in `src/features/audit/` (see its README); events are stored in `public.audit_events` and shown in the Developer *Activity* page.

## License

Copyright © 2026 SUC (شركة الشرق المتحدة لتأجير السيارات). All rights reserved.

This is not open-source software. No permission is given to use, copy, modify, share, publish or sell any part of it without the company's prior written permission. The full terms, in Arabic and English, are in [LICENSE](LICENSE).

Third-party packages, fonts and map data stay under their own licenses.
