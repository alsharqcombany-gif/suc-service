# SUC Services web application

This directory contains the Next.js App Router application. It is separate from the root Playwright tooling and from any Vite experiment.

## Requirements

- Node.js 20.9 or newer
- npm
- A Supabase project (for authentication)

## Run locally

```bash
npm install
cp .env.example .env.local   # then fill in the two values below
npm run dev                  # http://localhost:3000
```

Other commands, run from this directory:

```bash
npm run lint
npm test        # unit tests: audit core + auth/roles/permissions
npm run build
npm run start
```

`NEXT_PUBLIC_*` values are inlined into the browser bundle at build time, so set them before `npm run build` for a deployable build. The build itself works without them. Every request needs them: the proxy refreshes the Supabase session on each request and stops with a clear error if the variables are missing.

## Environment variables

| Variable | Where to find it | Exposure |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase dashboard → Project Settings → Data API (`https://<ref>.supabase.co`) | Public |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Project Settings → API Keys → publishable key (`sb_publishable_…`), or the legacy `anon` key | Public (protected by RLS) |
| `SUPABASE_SECRET_KEY` | Project Settings → API Keys → Secret keys (`sb_secret_…`) | **Server-only.** Used only by account requests, account review, and the provisioning scripts |
| `ADMIN_EMAIL` | Email of the single Admin account ("Ali") | Server-only, used by `npm run create-admin` |
| `DEVELOPER_EMAIL` | Email of the single Developer account | **Server-only.** Used by `npm run create-developer`, and by the server to decide which account may hold the Developer role. Leave it empty to disable the role. |

The secret key is read only in `src/lib/supabase/admin.ts` (marked `server-only`) and in the provisioning scripts (`scripts/`). Never put it in a `NEXT_PUBLIC_` variable: those are shipped to the browser. `src/lib/supabase/env.ts` refuses to start if it detects a secret or service-role key in the public variable. `.env.local` is git-ignored; only `.env.example` is committed.

## Supabase setup

1. Create a project (or reuse one) and copy the URL and publishable key into `.env.local`.
2. **Authentication → Sign In / Providers**: keep Email enabled. Leave **"Allow new users to sign up" turned off**; the server creates pending requests through the Admin Auth API, so the public signup endpoint is not needed.
3. **Authentication → URL Configuration**: set *Site URL* to the deployed origin (`http://localhost:3000` for local work), and add `http://localhost:3000/auth/confirm` (and each deployed origin's `/auth/confirm`) to *Redirect URLs*.
4. **Authentication → Emails → Reset Password** (recommended): change the link so it works on any device:
   `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next={{ .RedirectTo }}`
   Leave it as the default, and the PKCE `?code=` flow also works, but only in the browser that requested the reset.
5. **Create the single Admin** ("Ali") with `npm run create-admin`. It needs `SUPABASE_SECRET_KEY` and `ADMIN_EMAIL` in `.env.local`. It refuses if an Admin already exists or the email is taken. It generates a strong random password and writes it **only** to `.admin-credentials.local` (owner-only, git-ignored, never printed). Move the password to a password manager and delete the file.
6. **Create the single Developer** (system developer and technical support) with `npm run create-developer`. See [Developer provisioning](#developer-provisioning).
7. **Other users** request an account at `/{locale}/register`. The server creates a *pending* account (`app_metadata: { status: "pending", requested_role }`) with no role and no access, and Admin cannot be requested. **Only the Admin can approve or reject requests.** The Admin opens `/{locale}/notifications` to review pending account requests. The Developer can also open this page to provide support. Approval assigns a requestable role (never Admin or Developer); rejection deletes the pending account. The server re-checks the `accounts:review` permission on every list and decision, and changes only accounts that are still pending. For emergencies, the equivalent SQL is:

   ```sql
   update auth.users
   set raw_app_meta_data = (raw_app_meta_data - 'status') || '{"role": "worker"}'::jsonb
   where email = 'person@example.com';
   ```

   Valid values for approval: `followup`, `supervisor`, `worker`, `driver`. Never assign `admin` or `developer`: there is exactly one of each, created only by its script. The user must sign in again for a role change to apply to their token. A user without a valid role can't sign in to any page.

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

Developer permissions: every permission in `PERMISSIONS` (all five dashboards, Admin sections, account review), plus audit-log read access. Each authorization the Developer passes, and each Developer sign-in, is sent to the audit logger. Until a durable audit store is configured, those records are in memory in development. In production, the logger is not configured, so a structured `console.error` line is written instead (see `src/features/auth/developer-activity.ts`).

## Routes

Routes use locale prefixes for Arabic (`ar`, default), English (`en`), Hindi (`hi`), and Urdu (`ur`).

| Route | Access |
|---|---|
| `/{locale}/start` | Public start screen |
| `/{locale}/login` | Public. Email + password sign-in; signed-in users are redirected to their dashboard |
| `/{locale}/forgot-password` | Public. Requests a reset email; the response never reveals whether an account exists |
| `/{locale}/reset-password` | Needs the recovery session created by the email link |
| `/{locale}/register` | Public account request; the server creates a pending account with no role and no access (the requested role isn't effective until Admin approves) |
| `/{locale}/register/pending` | Shown after a request: awaiting Admin review |
| `/{locale}/notifications` | Admin and Developer. General center with live pending account requests and clearly labeled operational preview examples |
| `/{locale}/admin/{branches\|reports\|trips\|saved\|communications\|support}` | Admin and Developer. Trips shows an OpenStreetMap basemap zoomed to Saudi Arabia; the GPS feed is not connected. Other sections are empty UI shells |
| `/{locale}/account/profile` | Requires a signed-in account with an approved role; age, branch, and shift form is not saved |
| `/{locale}` | Follow-up Department dashboard |
| `/{locale}/roles/{admin\|followup\|supervisor\|worker\|driver}` | That role's dashboard only (Developer can open all) |
| `/auth/confirm` | Completes email links (`token_hash` or `code`) |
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
- **Roles** are read only from `app_metadata.role`, which users cannot change. Registration saves the requested role as pending metadata only; it does not grant access or assign the effective role. `user_metadata` is user-editable and is never used for authorization. Future RLS policies should use the same claim: `(auth.jwt() -> 'app_metadata' ->> 'role')`.
- **Errors** are mapped to generic, localized messages. Wrong email and wrong password show the same message.

## Roles

Five business roles plus the protected Developer system role (`src/lib/roles.ts`, documented in `../docs/ROLES_AND_PERMISSIONS.md`):

| Role | `app_metadata.role` | Current permissions |
|---|---|---|
| Admin | `admin` | `dashboard:admin`, `accounts:review` (approve/reject account requests) |
| Follow-up Department | `followup` | `dashboard:followup` |
| Maintenance Supervisor | `supervisor` | `dashboard:supervisor` |
| Worker | `worker` | `dashboard:worker` |
| Driver | `driver` | `dashboard:driver` |
| Developer (protected, one account) | `developer` | Every permission, including future ones. Honored only for the `DEVELOPER_EMAIL` account. |

Each business role can currently open only its own dashboard. Cross-role access (for example, Admin viewing other dashboards) is not confirmed, so it isn't granted; Developer is the deliberate exception. Change access in `ROLE_PERMISSIONS` only; never compare role names in pages or components. No business tables, workflows, or applied RLS policies exist yet. Proposed SQL is in `db/proposed/`.

## Other notes

Locale strings live in `src/i18n/messages/`, with server-only dictionary loading in `src/i18n/`. Reuse the SUC Services logo with `SUCServiceLogo` from `src/components/branding/suc-service-logo.tsx`. A server-only audit logging core lives in `src/features/audit/` (see its README) and is not yet connected to any workflow.
