# API overview

Start with this route map, then read the controller/DTO for exact validation and payloads. Swagger UI is configured at `/swagger/json`; its presence does not replace ownership/security tests.

## Shared conventions

- No global `/api` prefix is configured for the primary controllers. A legacy profile alias exists at `/api/getProfile`; use `/auth/profile` for current user-session restoration.
- Current IDs for users/stories/audio jobs are numbers; analysis job IDs and session IDs are UUID strings. Do not interchange analysis and generation job IDs.
- User endpoints use a user-audience bearer access token. Admin endpoints use an admin-audience token plus the appropriate current role. Cookie-based refresh/logout and browser origins are described in [admin-auth.md](admin-auth.md).
- Global ValidationPipe strips/validates DTO properties and rejects non-whitelisted properties. Use existing DTOs rather than assuming UI types validate incoming requests.
- Owner-scoped services reject inaccessible resources; do not implement ownership only in the frontend.
- File endpoints return binary audio/archive streams, not JSON URLs. API clients must request blobs/streams as appropriate.

## Authentication and roles

See [admin-auth.md](admin-auth.md) for the complete route table, body/cookie contracts, superadmin role management and first-account command. Registration creates normal users. Superadmin is a backend permission, not a separate login implementation.

Password recovery uses `POST /auth/forgot-password` with `{ email }` and `POST /auth/reset-password` with `{ token, password }`. Both are public, user-origin protected, independently rate-limited and return no-store responses. Reset links expire in 30 minutes, are single-use and revoke all prior sessions when consumed. Invalid/expired/reused links return 400 with `RESET_TOKEN_INVALID`; limits return 429 with Retry-After. See [password recovery](admin-auth.md#password-recovery) for eligibility, email configuration and migration/test requirements.

`GET /ai/test` is an allowlisted diagnostic, not a free health check. It uses the enabled Gemini primary from admin Providers & Models, retaining provider-enable and shared usage checks. Missing Gemini model configuration rejects the test before a provider request; it does not fall through to a separate environment model. Provider calls in diagnostic regression tests are mocked.

## Admin dashboard reporting

`GET /admin/dashboard?days=7|30` requires an active admin-audience session and
current ADMIN/SUPERADMIN role. The default is 30 days; other ranges return 400.
Responses use `Cache-Control: private, no-store`. Controller/service are in
`src/admin/`; existing admin guards and TokenService are reused.

The response contains `generatedAt`, UTC `range`, `totals`, `projectBreakdown`,
`audioJobs.statuses`, zero-filled `userGrowth`, `canViewUsers`, `recentUsers`, and
`recentFailedJobs`. Counts are read in one repeatable-read PostgreSQL transaction.

- Totals are all-time current records. Projects = Project + AudioStory +
  Studio2dProject; an audio story represents one project, not each scene/job.
  `projectBreakdown` has `projects`, `audioStories` and `studio2dProjects`
  (formerly `animationProjects`).
- Audio jobs are AudioGenerationJob records (multi-voice, including single-scene
  retries). Single-voice narration attempts and StoryAnalysisJob are excluded.
- Each retry job counts as a distinct job. All seven statuses are included in
  distribution; jobs with failures = FAILED + PARTIAL, not failed scene count.
- Growth is new User records per UTC calendar day, including today up to request
  time; it includes every account role, excludes pending registrations and
  zero-fills missing days. Counts do not represent historical deleted accounts.
- Recent users are the five newest accounts, selected safe fields only, returned
  exclusively to SUPERADMIN. Ordinary ADMIN receives an empty list and false
  `canViewUsers`. Recent FAILED/PARTIAL jobs expose only IDs, status, story title
  and `updated_at`; that timestamp is labelled last updated, not failure time.
- Errors propagate as errors; a database failure is not reported as zero usage.
  This endpoint is read-only and makes no AI/provider/storage calls.

Run `vitest run --config vitest.admin-dashboard.config.ts` with
`AUDIO_FLOW_TEST_DATABASE_URL` pointing at a disposable local database whose name
ends in `_test`. Without that variable database tests skip; application
DATABASE_URL is never the fallback. No schema migration is required.

## Story analysis and cast

Controller: `src/audio-stories/audio-stories.controller.ts`.

| Route                                               | Purpose                                                                               |
| --------------------------------------------------- | ------------------------------------------------------------------------------------- |
| POST /audio-stories                                 | Create an owned story (`title`, `content`).                                           |
| POST /audio-stories/import-csv                      | Import one CSV story locally; body `{csv,title?}`; returns HTTP 201 owned story. |
| POST /audio-stories/:id/import-csv                   | Atomically replace an owned multi-character story from CSV; HTTP 201. |
| GET /audio-stories                                  | List the user's stories.                                                              |
| GET /audio-stories/:id                              | Story details, analysis result/status and latest analysis job metadata.               |
| PATCH /audio-stories/:id                            | Edit title/content; changed content invalidates analysis and cancels active analysis. |
| DELETE /audio-stories/:id                           | Delete the owned database story; do not assume this garbage-collects remote files.    |
| POST /audio-stories/:id/analyze                     | HTTP 202: create/reuse an analysis attempt.                                           |
| GET /audio-stories/:id/analysis-jobs/latest         | Latest owned analysis job metadata.                                                   |
| GET /audio-stories/:id/analysis-jobs/:jobId/wait    | Wait for the owned attempt to finish; private/no-store, no polling.                   |
| POST /audio-stories/:id/analysis-jobs/:jobId/cancel | Cancel active analysis; fence late results.                                           |
| GET /audio-stories/:id/cast                         | Current character/voice assignments.                                                  |
| PATCH /audio-stories/:id/cast                       | Persist character voice assignments.                                                  |

CSV endpoints require authentication and the existing audio/maintenance admission flag. They parse on the backend without AI fallback or analysis credits, validate required camelCase columns/row order/gender consistency, and reuse the existing analysis input/scene bounds. Replacement rejects active generation/analysis and foreign/single-character stories. See [CSV contract](audio-flow.md#csv-import-and-canonical-analysis-shape).

Current create DTO caps title at 120 characters and content at 30,000. Title/content are required; UI defaults are not a promise that the API accepts missing fields. Read `src/audio-stories/dto/` and `src/ai/schemas/story-analysis.schema.ts` before changing analysis shape.

User story list/detail/create/update/import responses expose server-derived `inputSource` (`CSV` or `ANALYSIS`). The request does not accept a client source flag. CSV input is resolved from saved JSON provenance (including older CSV_IMPORT metadata); other drafts/results default to ANALYSIS. This public category is separate from provider routing. CSV analyze submissions return 409 `CSV_REIMPORT_REQUIRED` before job creation/credit reservation; use CSV replacement instead.

User story and analysis-job responses intentionally exclude provider routing metadata, including source/provider/model. That metadata remains persisted and is available only through the protected admin diagnostics routes.

## Multi-scene generation and files

Controller: `src/audio-generation/audio-generation.controller.ts`.

| Route                                                              | Purpose                                                                                    |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| POST /audio-generation/stories/:storyId/jobs                       | Create a generation job using current analyzed scenes/voices.                              |
| GET /audio-generation/stories/:storyId/jobs/latest                 | Restore the current/latest job after reload or tab navigation.                             |
| GET /audio-generation/jobs/:jobId                                  | Job counters and scene items, errors/retry times and audio metadata.                       |
| POST /audio-generation/jobs/:jobId/cancel                          | Cancel pending/processing/waiting work and retain completed audio.                         |
| POST /audio-generation/jobs/:jobId/retry                           | Create a **new** job for failed items of a FAILED/PARTIAL job.                             |
| POST /audio-generation/stories/:storyId/scenes/:sceneId/regenerate | Create a single-scene generation job; same action also serves a first generation.          |
| GET /audio-generation/stories/:storyId/audio-history               | Full current scene list, assigned voices, audio versions, last attempt and download names. |
| GET /audio-generation/audio/:audioId/stream                        | Authorized WAV streaming; byte ranges are supported.                                       |
| GET /audio-generation/stories/:storyId/download-zip                | ZIP of complete current scene audio.                                                       |
| POST /audio-generation/stories/:storyId/export-wav                 | Generate a persisted combined WAV asset.                                                   |
| GET /audio-generation/exports/:assetId/download                    | Download the owned combined export asset.                                                  |

A latest-job endpoint can send an empty body when no job exists. Browser consumers must normalize it to null and validate that job details contain an items array. The frontend decoder is `audio-generation-response.ts` in the web repo.

ZIP/combined export requires complete current audio. A past recording does not automatically count after script/voice/style changes. Partial retry jobs do not contain all story rows; use audio history as the row source. See [audio-flow.md](audio-flow.md) and [storage.md](storage.md).

## Single-voice narration

Controller: `src/audio-generation/single-voice.controller.ts`.

| Route                                                        | Purpose                                                                                                |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| POST /audio-generation/single/stories                        | Create narration project (`title`, `content`).                                                         |
| GET /audio-generation/single/stories/:storyId                | Saved draft, status, selected voice/style and current/previous asset metadata.                         |
| POST /audio-generation/single/stories/:storyId/generate      | Persist submitted draft/options and start narration (`voiceId`, optional `style`, `title`, `content`). |
| POST /audio-generation/single/stories/:storyId/cancel        | Stop remaining work and preserve previous completed narration.                                         |
| GET /audio-generation/single/stories/:storyId/audio/:audioId | Authorized saved narration stream.                                                                     |

Current script cap is 12,000 characters; supported speaking styles are validated by the service. A single-voice project uses its own status/attempt token, not a multi-scene job ID.

## Other current backend areas

| Area               | Routes / source                                                                                                                                                                                                        |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Voices             | GET /voices lists saved voices. POST /voices syncs provider voices and additionally requires the explicit diagnostic allowlist.                                                                                        |
| Gemini diagnostics | GET /ai/test and GET /ai/models require user auth plus `AI_DIAGNOSTICS_USER_IDS`. A role alone does not bypass this check. Diagnostics can consume provider usage.                                                     |
| Generic projects   | POST/GET /projects; GET/PATCH/DELETE /projects/:id. Controller: `src/projects/projects.controller.ts`.                                                                                                                 |
| 2D Studio          | Project routes under /studio-2d/projects (renamed from /animation, which no longer answers; the old scene routes were removed) and the asset library (Library and My Assets) under /studio-2d/library, /studio-2d/my-assets, /studio-2d/my-folders and /studio-2d/assets (Super Admin management under /admin/studio-2d/library, /folders and /assets). Source: `src/studio-2d/`. Guarded by sign-in and the `enable2dStudio` switch. The shared Audio area of the asset library is under /audio-library (Super Admin: /admin/audio-library), open while either `enable2dStudio` or `enable3dStudio` is on; see [Audio area](#audio-area-shared-by-2d-and-3d-studio). See [2D Studio projects](#2d-studio-projects-signed-in-owner). Persistence endpoints do not imply a video-rendering pipeline exists. |
| Script outline     | POST /script/outline/generate accepts title/language and uses the configured OpenAI model. Source: `src/script/`.                                                                                                      |

The shared Gemini usage caps do not automatically cover unrelated OpenAI features. A product-page route is not evidence the corresponding backend feature or billing enforcement is implemented.

## Error interpretation

| Status | Typical meaning                                                                                          |
| ------ | -------------------------------------------------------------------------------------------------------- |
| 400    | Invalid DTO, unsupported option, incomplete analysis/voices, missing current audio or stale retry input. |
| 401    | Missing/expired/revoked session or wrong token audience/purpose.                                         |
| 403    | Insufficient role, disallowed Origin or diagnostic allowlist denial.                                     |
| 404    | Resource missing or inaccessible to the requesting owner.                                                |
| 409    | Conflicting active generation or a role change that would remove the last superadmin.                    |
| 429    | Login/admission usage limit; inspect Retry-After or returned retry metadata.                             |
| 5xx    | Server/configuration/provider/storage error; inspect safe job status and server context.                 |

Temporary provider errors can appear as WAITING job state instead of a failing submission HTTP response. Preserve that distinction in clients. Never retry creation blindly on every HTTP error: a job may already exist; restore state first.

## Read-only admin audio job monitoring

ADMIN and SUPERADMIN can read `GET /admin/audio-jobs` and
`GET /admin/audio-jobs/:id`. The existing admin session/current-role guards apply;
normal user tokens are rejected. Responses are private/no-store. There are no
admin retry/cancel endpoints: users retain those actions on their own APIs.

List filters: optional `search` (story title or exact job ID), `status`, `userId`,
`storyId`, UTC `from`/`to` dates (`YYYY-MM-DD`), `limit` (1–100, default 25), and
`cursor`. Jobs sort by descending ID; nextCursor fetches older jobs. Dates filter
job creation time and include the entire `to` date. This list covers multi-voice
AudioGenerationJob records, including retry jobs; single-voice/analysis jobs are
not included. Owner IDs are shown without account emails or authentication data.

Details return job metadata and a paginated scene-item list (ascending item ID,
limit/cursor). Attempts, status, assigned voice ID snapshot, retry time and
sanitized errors support diagnosis. Scene text, storage keys, provider settings
and user credentials are not returned. There are no admin audio download or
playback endpoints in this change. UI refresh is manual; no extra polling loop.

Admin UI routes are `/audio-jobs` and `/audio-jobs/[jobId]`. Filters apply on form
submission; loaded-record count is not a total-match count. Long tables scroll
inside cards on phones. Loading, empty, request-error and missing-job states use
the existing theme, strings/config, UI primitives and authenticated API client.

Verification: API tests use `vitest.admin-audio-jobs.config.ts` and require an
explicit local `_test` AUDIO_FLOW_TEST_DATABASE_URL (no application DB fallback).
Frontend response checks run with `node --test tests/audio-jobs-response.test.cjs`.
No database migration or generation/provider calls are needed for this section.

## Analysis model setting (Super Admin)

`GET /admin/settings/analysis-model` returns `{ model, source }`, where source is `database`, `environment` or `default`. `PATCH` accepts `{ "model": "exact-gemini-model-id" }`; `{ "model": null }` deletes the override and restores the backend fallback. Before a new analysis routing configuration is saved, this legacy endpoint controls the Gemini default. After first routing save, PATCH returns 400 directing callers to the routing endpoint; GET remains a legacy value, not the effective routed provider. Both require an admin-realm session and the current SUPERADMIN database role. Writes enforce the existing admin-origin guard. Responses are private/no-store. Unknown fields and invalid model IDs are rejected.

Saving only validates a model ID's format (lowercase letters, digits, dots, underscores and hyphens, up to 120 characters). It does not call Google, list available models or guarantee access. This model endpoint does not manage credentials or select a different provider; provider credentials are read only from backend environment configuration.

## Runtime admin controls

All `/admin/config/*` routes require an admin-realm session, current SUPERADMIN role and the existing origin guard for writes. Responses are private/no-store. Admin clients use their existing auth/refresh flow; user sessions cannot access these routes.

| Route                                                       | Purpose                                                                                                                                                                                            |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET /admin/config/:section?locale=en                        | Read saved overrides (web) or effective values/defaults (private backend sections).                                                                                                                |
| PATCH /admin/config/:section                                | `{ values: { allowedKey: valueOrNull }, locale?: "en"                                                                                                                                              | "hi" }`; null removes an override.                                                      |
| PUT /admin/config/web-strings or /admin/config/web-settings | `{ values: { ...JSON }, locale?: "en"                                                                                                                                                              | "hi" }`; replaces the whole web override document, omitted keys restore local fallback. |
| GET /app-config?locale=en                                   | Public startup response `{ appSettings, appStrings, locale, features, maintenanceNotice }`; private backend settings and provider credentials are never included. Omit locale to use the configured default language. |
| GET /app-config/maintenance | Public no-store maintenance-only response `{ maintenanceMode, maintenanceNotice }`; no settings/strings or other feature flags. |

Allowed config sections: `web-settings`, `web-strings`, `features`, `models`, `processing`, `security`, `storage`, `payments`, `maintenance`, `pricing`, `finance`, `usage-billing`. Private backend sections reject unknown fields, wrong types and invalid ranges. Web documents accept arbitrary keys: App Strings requires text values; App Settings supports nested JSON objects/arrays, booleans, numbers, null and text. Existing home-setting types and en/hi language values are validated. Unsafe object keys are rejected or stripped by request transformation; documents are limited to 64 KB and 20 nesting levels. No generated catalog or cross-repository sync is required. Web JSON is public, so credentials belong only in backend environment configuration. Dashboard values override local values; nested objects merge, arrays replace, and false/0/empty text remain overrides. HTML/placeholders are stored as text and are not automatically executed/expanded. Missing keys/translations fall back to local defaults. Important settings controls edit the same JSON keys; no separate store exists. Whole-document publishes use last-publish-wins; private sections do not accept PUT.

The private `maintenance` section stores `noticeEnabled` (boolean, default false), `message` (plain text, max 500 characters, trimmed), `startsAt` and `endsAt` (canonical UTC ISO timestamps or empty draft values), plus `earlyReminderMinutes`, `soonReminderMinutes` and `finalReminderMinutes` (integers 1–1440 minutes before start, defaults 30/10/2, strictly descending). GET/PATCH `/admin/config/maintenance` use the existing current Super Admin/origin/session guards and private/no-store responses; no new schema/table is required. An enabled notice requires nonblank text and both times, with end strictly after start. Validation runs inside the existing shared configuration-write transaction/lock, including partial patches and null resets, so concurrent edits cannot commit an invalid enabled notice. Unknown keys/types are rejected. Null resets fields to defaults when the resulting whole document is valid.

Public `/app-config` adds `maintenanceNotice`: null when disabled, missing/invalid or expired; otherwise only `{ enabled: true, message, startsAt, endsAt, reminderMinutes: [early, soon, final] }`. Advance notices are visible as soon as enabled, before their planned start, until the estimated end. Older clients can ignore the new field; newer clients accept its absence from older APIs. Message text is public and must not contain secrets. Notice times never schedule `features.maintenanceMode` or affect jobs/payments. That switch remains separate/manual. The user web app loads normal public configuration once per page load and polls only maintenance status/notice about every 30 seconds while visible, without immediate focus or tab-return fetches; the shared modal shows one announcement and then the upcoming pre-start reminder thresholds, coalescing missed stages. It does not repeat on an elapsed dismissal interval. Actual maintenance remains manual.

The retired `reminderIntervalMinutes` field is no longer accepted/read/published; existing stored interval values are ignored and removed on the next successful maintenance save. Threshold/order validation occurs under the same transaction lock as notice-window validation. Existing notices without threshold overrides use server defaults. Deploy admin/API/web changes together; no schema migration or environment change is needed.

Actual maintenance blocks admission through `audioEnabled`, `analysisEnabled` and `scriptEnabled` checks. Provider checks (`geminiEnabled`/`openaiEnabled`) enforce their own switches without the maintenance admission flag, so accepted jobs can continue provider work during maintenance. Explicitly disabling a provider still blocks its next call; it is distinct from maintenance. This is not a worker drain or server-wide 503 mechanism. Reads/downloads/cancel, ownership/credits enforcement and payment settlement retain their existing behavior.

The private `storage` section contains boolean `cleanupEnabled` (default true). GET/PATCH `/admin/config/storage` reuse current Super Admin/session/origin guards and private/no-store responses. Saved values are stored as typed JSON under `backend_settings.storage`, never returned by public app-config. A null patch removes the override and restores legacy environment/default behavior. The cleanup worker checks before each file and polls configuration every 30 seconds; already-started deletion may finish. Settings failures do not allow deletion.

The private `security` section stores four numeric password-login limits: `adminLoginAccountLimit`, `adminLoginIpLimit`, `loginAccountLimit`, `loginIpLimit` (integers 1–1,000,000). Super Admin-only access is enforced by the existing runtime controller guards. They use `backend_settings.security`, with legacy environment/default fallback and null-to-reset behavior. Changes affect the next login attempt without clearing persistent counters. These settings are not credentials and are not encrypted; email/IP counter identifiers remain hashed. See [login limits](admin-auth.md#password-login-rate-limits).

The private `payments` section exposes boolean `checkoutEnabled` through GET/PATCH `/admin/config/payments`. Current SUPERADMIN/session/origin guards enforce reads/writes; normal admins and users cannot manage it. Saved `backend_settings.payments.checkoutEnabled` overrides the legacy exact-string `RAZORPAY_ENABLED=true` fallback; absent both, checkout defaults off. Null removes the saved override. Values must be booleans and unknown fields/secrets are rejected. This private setting is excluded from public app-config and appears in guarded configuration export/debug with its source.

`GET /credits/payments/config` keeps its existing `{ enabled, mode }` response: enabled requires the saved/effective switch plus configured credentials. Every new order request checks the switch before creating a purchase or contacting Razorpay. OFF returns 503 for checkout creation but leaves existing `/verify`, `/refresh` and authenticated/signed webhook processing available; in-progress checkout requests may finish. Settings failure blocks new checkouts safely. API key ID/secret and webhook secret remain environment-only. No schema migration or API restart is needed for toggle changes.

Pricing drives wallet reservations and settlement; see Wallet and payments below. Analysis provider/model selection and fallback use the separate routing endpoint below. Gemini audio and OpenAI outlines retain their existing configuration. Each provider has one selected key; analysis, outlines and audio have no automatic key rotation. TTS rate limits may schedule a job retry with the same key. The legacy analysis-model endpoint remains writable only until routing configuration is saved.

The /app-config endpoint replaces /public/config; deploy the maintenance-status endpoint on the API before the updated web client. The backend never publishes provider credentials or whole private sections. Only allowlisted feature flags and enabled, unexpired notice fields are published. The browser fetches full config at startup only, behind the initial loader; client navigation, clicks, focus and tab return reuse the global snapshot. Normal configuration/string/locale/module-display changes require a full page reload. Startup failure retains existing local defaults. Separate maintenance polling retains the last successful maintenance state on errors. No frontend client secret is required for public data. Admin reads/writes retain independent admin-session/current-role/origin checks.

Public GET `/app-config/maintenance` returns only `{ maintenanceMode: boolean, maintenanceNotice: null | { enabled, message, startsAt, endsAt, reminderMinutes } }` with `Cache-Control: no-store`. It reuses the existing private feature/notice settings and the bootstrap notice allowlist, without fetching web settings/strings or publishing other feature flags, private controls or credentials. Disabled, invalid and expired notices are null, including withdrawal of a previously shown notice. The updated web client checks this endpoint about every 30 seconds while visible, skips global loading, deduplicates concurrent reads and preserves its last state on failures. Initial bootstrap still includes maintenance state for the first render. Deploy API before web; no migration or admin-control change is required. Backend authorization and feature admission continue to use current server settings independently of the frozen frontend configuration.

## Wallet and payments

Authenticated user routes: GET `/credits/wallet`, GET `/credits/history?cursor=...`, POST `/credits/quote` (kind ANALYSIS/AUDIO/SINGLE_AUDIO, storyId and optional sceneId/jobId/content). Wallet includes available/reserved balance, recent ledger, recent purchases, active packs and current pricing. Quotes return a maximum usage reservation and safe `billing` metadata. See usage-based charging below. Insufficient balance returns 402; payment-review block returns 403. Quotes and generation enforce story ownership; history cursors cannot read another wallet.

GET `/credits/payments/config` returns enabled/mode only. POST `/credits/payments/orders` takes packId/requestId UUIDs, POST `/credits/payments/:purchaseId/verify` takes paymentId/signature, and POST `/credits/payments/:purchaseId/refresh` reconciles a lost callback. POST `/credits/payments/webhook` uses raw-body HMAC rather than browser authentication. Browser routes retain existing user auth/origin checks.

Local webhook testing uses a public HTTPS tunnel ending in `/credits/payments/webhook`; keep frontend/admin origins on localhost. For webhook-only exposure, point the tunnel at a localhost-bound filtering proxy (for example port 4001) that forwards only the exact POST path to backend port 4000 and returns 404 for all other paths/methods. Forward raw request bytes and Razorpay signature/event-ID headers unchanged; never serve local directories or forward arbitrary caller-supplied upstream URLs. Stop/remove earlier full-backend shares and stop the tunnel after testing. Use Razorpay Test Mode, a matching test API key pair, and the same webhook-specific secret in Razorpay and backend `RAZORPAY_WEBHOOK_SECRET`. Enable `payment.captured`, `order.paid`, `refund.processed` and `payment.dispute.created`. Razorpay currently documents `ngrok.io` as blocked and recommends zrok for local delivery; verify current [local testing guidance](https://razorpay.com/docs/webhooks/validate-test/) before choosing a tunnel. Installing a tunnel alone does not configure its account, register a webhook or fix API credential 401 errors. An unsigned request returning 400 validates signature rejection, not successful end-to-end payment delivery. When local and sandbox endpoints use the same Razorpay test account, avoid sending the same test events to the unintended environment. Keep tokens/secrets out of code, docs and chat; agents do not edit real environment files.

Super Admin only: GET `/admin/credits/users?search=...`, GET `/admin/credits/users/:id`, POST `/admin/credits/users/:id/adjust` (signed integer amount, required reason, UUID requestId, optional unblock), GET/POST `/admin/credits/packs`, PATCH `/admin/credits/packs/:id`. Ordinary admins cannot change credits or packs. Deactivate packs rather than deleting payment history. The ledger records actor, reason, idempotency reference and settlement state; story deletion retains accounting history.

### Configuration export and debug (Super Admin only)

`GET /admin/config/export` downloads versioned grouped saved overrides plus credit
pack definitions and safe credential/payment availability. `GET /admin/config/debug`
adds effective backend values and their sources. Both reuse origin/admin/superadmin
guards and private/no-store headers; ordinary admins/users cannot access them.
No credentials or environment dump is returned.
There is no import route. [configuration-store.ts](../src/settings/configuration-store.ts) defines the section/group mapping; see [developer setup](../README.md) for migration and test commands. Existing section URLs,
analysis-model configuration and public app-config payloads remain available; provider keys are managed only through backend environment configuration.

## Admin analysis monitoring

- `GET /admin/analysis-jobs`: read-only ADMIN/SUPERADMIN list using the existing
  admin-realm authentication and current-role guards. Query: `limit` (1–100,
  default 25), UUID `cursor`, `search` (max 120), analysis `status`, positive
  `userId`/`storyId`, and inclusive UTC `from`/`to` dates (`YYYY-MM-DD`).
  Search matches job UUID/story title or numeric user/story IDs. Results are
  `{ jobs, nextCursor }`, ordered by createdAt then UUID descending. An unknown
  cursor returns 400; refresh the list. Script/result payloads are omitted here.
- `GET /admin/analysis-jobs/:id`: UUID job detail with `job` metadata, submitted
  `contentSnapshot`/`contentHash`, and `currentStoryAnalysis` containing status,
  analyzedAt, contentMatchesJob and the current story result (possibly null).
  Unknown jobs return 404. Invalid IDs/filters return 400. No mutation route is
  added. Both responses use `Cache-Control: private, no-store`.

List/detail job metadata includes nullable `successfulProvider`/`successfulModel`.
Detail adds `job.resultSnapshot` (this job's validated successful result or null)
and `attemptHistory: { attempts, nextCursor }` with the first 25 request records.
`currentStoryAnalysis` remains explicitly current story data, not the selected
job's historical result. Older jobs have null historical/model fields; no guessed
backfill is performed. Latest job errors may clear on retry/success while attempt
errors remain available.

`GET /admin/analysis-jobs/:id/attempts?limit=25&cursor=<attempt-uuid>` uses the same
ADMIN/SUPERADMIN guards and private/no-store headers. Limit is 1–100. Records are
ordered by unique per-job sequence; a cursor must belong to that job (400 if not).
Unknown jobs return 404. Rows expose id, sequence, provider/model, kind, status,
startedAt, responseAt, finishedAt, durationMs, errorCategory, providerHttpStatus,
providerErrorCode and redacted errorMessage. This endpoint contains no script,
failed response body, credential or worker-lease fields. It has no mutations.

Deploy `20261027120000_analysis_attempt_history` and regenerate Prisma before
running the updated backend. Existing user job DTOs and billing/routing contracts
are unchanged. Local parsing/cache hits are not model request successes; cancelled,
interrupted and running calls must not enter completed-model-attempt denominators.
See [attempt semantics](audio-flow.md#admin-analysis-inspection) before reporting
latency, availability or success percentages.

## Analysis routing settings (Super Admin)

`GET /admin/settings/analysis` returns the effective configuration;
`PATCH /admin/settings/analysis` accepts `{ "configuration": { ... } }` with:

- `primaryProvider`: `gemini` or `openai`.
- `providerFallback`: boolean. When false, only the selected provider is used.
- `retryLimit`: integer 0–10, additional delayed retries of the original primary.
- `retryDelaySeconds`: integer 1–120; applies only after the initial candidate list.
- `providers.gemini` and `providers.openai`: each `{ primaryModel, models }`.
  `models` is an ordered list of at most 20 `{ id, enabled }` entries. IDs are
  unique within a provider and follow the existing 120-character model-ID format.
  `primaryModel` must name an enabled entry. An unused provider may have null
  primary and an empty/disabled-only list; the selected provider must be usable.
  Enabling fallback requires usable primaries for both providers.

Existing admin-realm/current SUPERADMIN role/origin guards apply. Responses are
private/no-store; unknown fields, unusable primaries and invalid limits return
400. The shared configuration writer persists the non-secret `analysis_settings`
JSON document without a new table/migration. It is excluded from public app-config
and included in authenticated configuration export/debug. No credentials are
accepted here; use existing provider-key controls. Saving does not contact either
provider or guarantee a model supports the required structured output.

Remove models by omitting them from the next saved list, or disable them by
setting enabled=false. Primary replacement is validated before either action.
Empty backups are valid. A running job retains its captured model configuration;
provider feature flags/credential access checks remain authoritative per call.
History is not deleted when configuration entries are removed. See
[audio flow](audio-flow.md#analysis-jobs) for busy/429 routing and cancellation.

## Analysis performance monitoring

`GET /admin/analysis-performance` is read-only ADMIN/SUPERADMIN, using the existing
admin-realm/current-role guards and private/no-store responses. Query fields:
`days` (1, 7, 30, 90; default 7), optional exact `provider` (gemini/openai), optional
exact `model` (existing model-ID format), `page` (1–10000), `limit` (1–100; default
25), and optional ISO `asOf` no later than now. Unknown/invalid fields return 400.

The cohort starts at UTC midnight days-1 days before the cutoff, and ends at
asOf/current time, filtered by request startedAt. asOf pins the start-time cohort
for model-page continuation; it is not historical reconstruction of past request
statuses. Every response uses a repeatable-read transaction for consistent
aggregate/model/recent-job reads. Requests already in that cohort can finish
between pages; Refresh starts a new report cohort.

Response: from/to, selected filters, totals, paginated models, page/nextPage and
latest 10 recentJobs with recorded matching requests. Aggregation is performed in
PostgreSQL over the full filtered cohort, not only the displayed model page.
Models are ordered by provider/model, not ranked by quality. Exact model filters
can inspect historical models removed from configuration. Recent jobs may have
succeeded on a different model after a matching failed attempt; open job details.
No prompts, snapshots, failed response bodies or keys are included here.

Completed attempts = COMPLETED + FAILED, excluding FAILED/COMMIT_FAILED. Rates
use that denominator and are null when it is empty. Busy/server errors use FAILED
with errorCategory BUSY; rate/quota errors use HTTP 429 separately. Running,
cancelled, interrupted and local commit failures are returned as excluded counts.
Average/median timing uses successful rows with recorded duration only; global
median is computed from raw successes, not from model medians. latencySamples
reports the number of measured successes. Success is validated/committed output,
not semantic accuracy, and fallback samples are not controlled benchmarks.

No new schema/migration, job dispatch, configuration writes or billing changes
are introduced. The existing analysis-attempt-history migration must already be
applied. This API does not execute any AI/provider request.

## Finance ledger and reporting (Super Admin)

Deploy migration `20261031130000_finance_ledger` and regenerate Prisma before running this backend. It adds financial records without deleting or repricing operational history. Real environments are not migrated by repository tests. Set deployment-only `APP_ENV=local`, `sandbox` or `production`; hosted sandbox and production still use `NODE_ENV=production`. Missing APP_ENV in a production-mode process records `unclassified`, not an inferred production environment. Configure the tag before collecting new records; changing it does not migrate history.

All `/admin/finance` routes require the existing admin-realm session, current database `SUPERADMIN` role and mutation-origin guard. GET responses use `private, no-store`. No finance data/settings are published through app-config. Provider credentials remain environment-only.

| Route | Contract |
| --- | --- |
| GET `/admin/finance/metadata` | Current deployment tag and supported billing unit names |
| GET `/admin/finance/overview` | Cash, consumed-credit valuation, current outstanding lots, cost coverage, reliability, daily usage and up to 100 credit-reference groups |
| GET `/admin/finance/model-costs` | Model/route/feature/operation-kind cost per 1,000 original characters, successful-sample percentiles and coverage; accepted-operation cohort with 50 grouped rows/page |
| GET `/admin/finance/usage` | SDK invocation ledger, requested/served model, provider/route/request ID, job/reference, quantities, immutable rate snapshot, estimated/confirmed INR cost and HTTP outcome |
| GET `/admin/finance/payments` | Observed captured-payment snapshots and reviewed deductions; TEST/LIVE is separate from deployment tag |
| GET `/admin/finance/expenses`, `/statements` | Infrastructure service periods and verified provider invoice periods |
| GET `/admin/finance/audit` | Finance writes/reconciliation history; database-wide rather than deployment-filtered |
| GET/POST `/admin/finance/rates` | List the latest 200 immutable rate versions / create a version |
| POST `/admin/finance/expenses`, `/statements` | Record an invoice or expense with UUID requestId, source note, currency/FX snapshot and service period |
| PATCH `/admin/finance/usage/:id` | `{ confirmedInr, note }`; records an explicitly reconciled request cost, retaining the estimate |
| PATCH `/admin/finance/payments/:id` | `{ feeInr, feeTaxInr, salesTaxInr, refundedInr, reviewRequired, note }`; financial review only, not wallet adjustment/refund execution/unblocking |
| POST `/admin/finance/review` | `{ environment, periodStart, periodEnd, expensesComplete, billingComplete, note }`; reviews one exact report period |
| POST `/admin/finance/proposal` | `{ costInr, netInrPerCredit? }`; returns minimum net revenue and optional rounded-up credits using private margin defaults |

Report queries require ISO-offset `from`, exclusive `to` and `environment`; periods are positive and at most 366 days. `page` starts at 1; lists return `{ rows, total }` with 50 records/page. Usage accepts exact provider/model/feature and positive userId/storyId filters. Overview aggregation is capped at 10,000 records per source, exposing `coverage.truncated` and suppressing reviewed profit when exceeded. Use narrower periods; this is not an unbounded accounting export. The admin exports only the loaded list page, escaping spreadsheet formulas. Outstanding values describe current available plus reserved credits, not an historical balance as of the report end.

Amounts and FX are decimal **strings**, with up to eight decimal places; backend calculations use Prisma.Decimal. Positive FX is required, and INR requires FX 1. Rate writes accept provider/model/billingRoute (DIRECT for current adapters), currency/fxToInr/effectiveFrom/note and `unitRates`, e.g. `{ "inputTextTokens": { "amount": "0.10", "per": 1000000 } }`. This is an illustrative shape, not an actual provider price. Supported units are inputTextTokens, cachedInputTokens, outputTextTokens, outputAudioTokens, audioSeconds, imageCount, videoSeconds and renderSeconds. Configure actual verified rates; none are seeded. Versions must advance the effective time for the same route/model. Historical snapshots do not change after later rate/FX updates; a newly supplied backdated first rate does not automatically price older unpriced requests. Correct those with documented reconciliation. Rate entry currently models flat per-unit estimates; tiered pricing, discounts, minimum charges, provider adjustments and future gateway charges require suitable invoice/request reconciliation rather than a claim of exact automated billing.

Expenses accept category HOSTING/DATABASE/STORAGE/VPS/DOMAIN/OTHER, service/reference, amount/currency/FX, periodStart/periodEnd, environment, recurrence ONE_TIME/MONTHLY/YEARLY, status ESTIMATED/CONFIRMED and note. Recurrence describes an entered service period; it does not manufacture future invoices. Costs are allocated proportionally to period overlap. Provider statements accept provider/billingRoute/reference, amount/currency/FX, period/environment and note. Their periods cannot overlap for one provider/route/environment. Fully contained provider invoice totals **replace**, rather than add to, covered request estimates in overview AI cost. Partial statement overlaps remain explicitly incomplete; daily/job breakdowns retain request estimates and do not allocate invoice totals or overhead. Record AI invoices as statements and payment fees as payment deductions, not duplicate infrastructure expenses. Duplicate request IDs return the original identical record; changed payloads are rejected.

Private runtime section `finance` uses the existing Configuration writer: `targetMarginBps` (0–9900; default 5000) and `costAllowanceBps` (0–100000; default 1000). Proposal = base cost × (1 + allowance) ÷ (1 − margin). Net INR per credit must already account for discounts, bonus credits and applicable deductions. The proposal calculator does not publish prices. These margin/allowance settings apply to new usage reservations; accepted work keeps its saved policy.

### Observed model cost per 1,000 characters

Apply additive migration `20261101010000_model_cost_snapshots` and regenerate Prisma before deploying the matching backend/admin. New accepted analysis, single-audio and individual multi-scene holds snapshot `inputCharacters` (Unicode code points in each trimmed submitted text, summed) and deployment environment. Characters are not token counts, words or distinct cast members. Single audio uses the submitted script including emotion tags; multi audio uses scene text; analysis uses the full script. No script content is added to the finance tables. Idempotent admission never replaces the snapshot. The first terminal `workOutcome` records SUCCEEDED, UNSUCCESSFUL (failure/cancellation), or NO_PROVIDER for completed local/cache work independently of financial REVIEW/SETTLED status. Existing snapshots are not inferred from editable stories, and historical nullable fields are not backfilled.

`GET /admin/finance/model-costs` accepts the same required date/environment filters and optional exact provider/model/feature/userId/storyId filters as usage. Dates select reservation `createdAt` in `[from,to)`, not call time. All recorded calls for those references are included, even when they finish later. Refresh to include completion/reconciliation updates. Provider/model filters apply after collecting the operation's full call set, so hiding a fallback model cannot make a mixed-model operation look standalone. Models mean requested/priced model IDs. Source reads use one repeatable-read transaction and are bounded at 10,000 operations and calls each; truncation withholds all normalized rates and marks displayed totals partial. Narrow the dates to recover full coverage. Groups are deterministic and paginated after aggregation.

Each model/route/feature/kind row contains accepted operation/call counts, failed SDK calls, multiple-call operations, mixed-model operations, unsuccessful operations and unknown-cost/incomplete counts. Calls can represent chunks, retries or fallback; multiple-call counts are **not** exact retry counts. Every captured cost is included once (confirmed request cost takes precedence over its saved estimate). A complete sample requires positive original characters, terminal work outcome, all expected `providerCalls` recorded, no STARTED call and known costs for every call across the operation. Missing prices/usage/failed-call costs, unknown outcomes and missing original text do not become free samples. Explicit known zero remains zero. Coverage counts overlap; historical/unlinked analysis/TTS calls without text snapshots are a separate invocation-date count, not part of the accepted-operation denominator. Completed no-provider operations are counted separately without invented model inference cost.

`weightedCostPer1000Inr = sum(eligible model-call cost) / sum(original characters counted once per eligible operation for that model) × 1000`. It includes complete unsuccessful work and each model's contribution to complete fallback work, so it is **not** a standalone selling rate or additive denominator across model rows. `standaloneSuccessCostPer1000Inr` uses only complete successful operations that called one model/route/feature; all repeated calls for that operation are included in cost. P50/P95/max are nearest-rank percentiles of those individual operations' normalized costs. Analysis, SINGLE_AUDIO and AUDIO (one multi-scene item) remain separate; a scene is not a full-story sample. No sample yields null rates, not ₹0. All monetary metrics are decimal INR strings with eight decimal places, calculated with Prisma.Decimal. Known partial cost is separate from the eligible numerator.

This is observed inference cost, not an invoice guarantee or automated price recommendation. Saved estimates retain their rate/FX snapshots; use documented request-cost reconciliation for missing costs. Provider statement totals are not allocated to model samples. Payment fees, infrastructure, margin and automatic rate publication are excluded. Reliable calibration still needs representative samples and review of coverage/estimated versus confirmed cost. Automatic advisory selling rates are implemented below; final upfront billing remains a separate pending change.

### Automatic advisory selling rates

The same private `GET /admin/finance/model-costs` response now adds a `recommendationPolicy` snapshot and suggestion fields per model group. This is a read-only calculation: it does not publish or save provider/customer rates, adjust packs, change wallet balances, or replace reservation billing. No additional migration, provider call or environment variable is required beyond the model-cost snapshots prerequisite.

Policy reuses private `finance.targetMarginBps` and `costAllowanceBps`, plus `usageBilling.creditValuePaise`. New private Finance controls `recommendationMinimumSamples` (default 20, integer 1–10,000) and `recommendationMinimumCharacters` (default 10,000, integer 1–1,000,000) gate suggestions. They are Super Admin-only typed JSON settings, excluded from public app-config; null resets to the default using the existing configuration writer. These are configurable planning safeguards, not a statistical confidence claim. Changing them affects report calculations only; changing existing margin/overhead still follows the established new-reservation policy. Report reads configuration and source data in one repeatable-read transaction.

For a complete single-model group, let `S` be total successful cost, `C` successful original characters, and `F` complete unsuccessful cost (including cancelled work with known cost). Failure allowance per 1,000 delivered characters is `F / C × 1000`. Risk-adjusted baseline is `max(S / C × 1000, successful P95 normalized cost) + failure allowance`. This includes captured repeated/chunk/retry calls in successful cost once, rather than adding a second retry surcharge. Expensive outliers above P95 still affect the weighted mean. No successful-output denominator is replaced by failed-input characters. Suggested net revenue is `baseline × (1 + overheadBps / 10000) / (1 − marginBps / 10000)`, and suggested credits are `ceil(net revenue / (creditValuePaise / 100))`. Existing decimal arithmetic is reused. `failureCostPer1000Inr`, `riskAdjustedCostPer1000Inr`, `suggestedRevenuePer1000Inr` are decimal strings; `suggestedCreditsPer1000` is an integer string. This is a per-1,000-character planning rate, not the final quote for a particular request.

`recommendationStatus` is BLOCKED, ESTIMATED (at least one eligible call uses an estimate, including an explicit zero estimate), or CONFIRMED (all included call costs were reconciled). CONFIRMED describes request costs, not price approval or an invoice guarantee. `estimatedCostCalls` and `confirmedCostCalls` distinguish known zero estimates from reconciled zero. A blocked row has null suggestion/baseline fields and nonempty `recommendationReasons`: TRUNCATED, HISTORICAL_GAPS, UNATTRIBUTED_WORK, INCOMPLETE_COVERAGE, MIXED_MODELS, INSUFFICIENT_SAMPLES, INSUFFICIENT_CHARACTERS, NO_SUCCESSFUL_OUTPUT or ZERO_OBSERVED_COST. No zero-cost sample is automatically turned into a free selling price.

Any incomplete/active/unknown operation in a model group, mixed-model work, insufficient successful samples/characters, or zero observed eligible cost withholds its suggestion. Source truncation and historical calls within the selected report filters withhold every suggestion. `coverage.unattributedOperations` counts accepted operations without calls that cannot safely be assigned to a model, before provider/model/feature filtering; such gaps conservatively withhold suggestions across the selected operation cohort. Narrow the cohort/reconcile/finish missing work rather than inventing an allocation. Completed NO_PROVIDER work does not block. Mixed fallback costs remain visible but require separate calibration instead of assuming a model contribution is a full output cost.

Suggestions retain historical saved supplier rates/FX, not today's replacement prices. Recalibrate after supplier/model/price changes and verify estimates against invoices. Payment fees, hosting, discounted packs and costs outside captured inference are not automatically synchronized; choose a realistic overhead allowance and check the assumed credit value against net pack proceeds. This does not guarantee profitability on every expensive request. Representative real-provider calibration and approved upfront-price publication/deduction remain pending points 3–4.

### Cost and revenue coverage

Native Gemini analysis/TTS/diagnostics and OpenAI analysis/outline/text calls record SDK invocations before response parsing. Local CSV/parser work and cache hits make no provider call and create no invented inference charge. In-process scope links analysis attempts and single/multi audio credit references across chunks/retries/fallback. Prompt/script/audio payloads and credentials are absent from the finance ledger. Provider usage is recorded even if subsequent JSON/audio validation fails. SDK success is not a claim that the application accepted the output; analysis inspection retains that outcome separately. Internal SDK HTTP retries may not be individually observable; this feature does not add another retry owner or alter existing retry policy. Metadata model/voice-list requests are not presented as billed inference.

Gemini input cache is separated from total prompt tokens; output thinking tokens are counted separately from candidate output. OpenAI cached input is separated, while reasoning is already included in output_tokens. Missing/malformed usage, unsupported modalities, failed requests with no usage or missing nonzero-unit rates remain **unknown**, not free. Provider invoices/explicit confirmed-cost reconciliation can resolve them. A usage-ledger persistence failure logs a generic warning and preserves provider behavior; the ledger is best-effort, so period review must compare provider invoices, not assume instrumentation proves complete billing coverage. Stale STARTED rows remain unreconciled.

Positive purchase grants create PAID FIFO value lots from the immutable purchase amount divided by credits issued, including pack discounts/bonus quantities. Welcome/manual grants are PROMOTIONAL; a previously untracked opening balance is UNKNOWN. Reservations allocate lots within the existing user-locked wallet transaction; completion recognizes consumption, failure/cancellation restores the same lots exactly once. Negative manual adjustments consume value without recognizing sales revenue. Financial records do not authorize spending or replace CreditTransaction/User balances. Historical missing value is not guessed. Allocations retain the deployment tag used at reservation; changing deployment tags mid-wallet is not a supported migration strategy.

Captured payment metadata comes from the already verified provider fetch, not an unverified browser/webhook body. The first observed capture is timestamped locally; this is not a bank-settlement ledger or a reconstruction of historical capture dates. Fees/refunds refresh monotonically for the original purchase/payment. In [Razorpay's payment entity](https://razorpay.com/docs/api/payments/entity), `fee` includes GST and `tax` is its tax component; do not deduct both. Processing GST and seller sales tax are separate. Seller sales tax/deductions require explicit review. Full refunds may leave processing fees, yielding negative net cash. Changed provider fee/refund observations invalidate the prior deduction verification. Refund/dispute holds and manual wallet review remain the existing payment workflow.

Cash collected is distinct from earned revenue. Paid-credit consumption uses its purchase value; proportional verified processing/sales-tax deductions derive known net consumed revenue. Promotional consumption contributes no invented revenue. Unknown/legacy value, refunded funding or unresolved review suppresses confirmed profit. Reports expose partial known totals and coverage, not zeros pretending to be complete costs. Reviewed operating result requires an exact up-to-date period review, confirmed request charges or covering provider statements, confirmed expenses and complete valuation. Later relevant records invalidate that review. Legacy payments/consumption without finance coverage suppress profit. Reviewed results are operational accounting views requiring owner reconciliation; they do not establish tax reporting, payout settlement or automatic invoice synchronization.

Financial records survive deletion of operational jobs/assets; no prompt/media retention is added. Future gateway adapters can populate the same unit/route/request fields; LiteLLM, Vercel AI Gateway and OpenRouter are **not** installed or activated by this implementation.


### Usage-based charging

There is one customer charging system: measured provider usage at each invocation's saved provider/model/route price and FX, plus estimated overhead and target profit margin. No selectable fixed-rate/legacy mode or free-offer switch remains. `pricing` now exposes welcomeCredits only; saved removed generation-rate fields are ignored and writes to them are rejected. Existing historical reservations without usage records retain completion/refund handling solely to avoid repricing or stranding accepted work; they are not a selectable pricing mode.

Apply additive migration 20261031183000_usage_billing and regenerate Prisma before running this version. This simplification needs no further schema migration or environment variable. Current SUPERADMIN/session/origin guards protect private `usage-billing` settings in backend_settings. Fields: creditValuePaise (1–1,000,000, default 1), analysisReservationCreditsPer1000Characters and audioReservationCreditsPer1000Characters (0–1,000,000, default 0), analysisMaximumCredits and audioMaximumCredits (null or integer 0–1,000,000, default null). Removed enabled/freeOffer/analysisReservationCredits keys are ignored if stored and rejected on write. Empty optional admin cap inputs send null, removing the override and restoring null. Zero is preserved, not treated as missing.

Caps are independent: null means normal usage charging, 0 explicitly makes that operation free, 20 means actual charge up to 20 credits. A positive cap does not force charging that amount. A zero reservation budget alone never means free: a positive budget is required for a paid operation; otherwise admission fails safely. Configure budgets and verified Finance prices/FX before paid use. Welcome credits and packs remain shared. Provider/model prices remain separate Finance rate versions; caps/budgets are operation-specific, not a per-model override system.

The display/initial hold is ceil(trimmed Unicode script characters × operation budget / 1000), rounded per scene/output and summed, then limited by the operation cap if set. Analysis uses the full saved script; single audio uses submitted draft content. Text edits recalculate locally without provider calls or per-keystroke quotes. These are conservative reservation budgets, not exact token estimates or provider spend limits. Final credits = ceil(providerCostInr × (1 + overheadBps/10000) / (1 - marginBps/10000) × 100 / creditValuePaise), bounded by the accepted hold. Overhead is an allowance, not exact per-job hosting/storage allocation. Discounts, grants, fees, failures, rounding and caps can lower actual profit; target margin is not guaranteed.

A multi-scene request's cap is shared once across its scene holds, using deterministic proportional allocation by uncapped text budgets in item-ID order. Integer cumulative rounding makes shares sum exactly to the request hold. Independent scene settlement cannot charge above its share, so total charges cannot exceed the request cap; unused shares are not redistributed after partial success/failure. A scene with zero share is free to the user while actual provider costs remain recorded. Individual scene generation/retry and a later manual regeneration are new requests with their own quotes/caps. Internal retries reuse the existing hold.

Wallet/quote billing metadata contains only the two public budgets and two optional caps, never private credit conversion or margin. Quotes no longer return pricingMode. Analysis, multi generation/retry, individual-scene and single generation submissions echo maxCredits (integer 0–2,000,000,000); missing/changed caps return 409 CREDIT_QUOTE_CHANGED before paid admission. Current ownership, block and balance checks remain authoritative. Clients must deploy with this backend; an old client fails safely rather than selecting a fallback fixed price.

Acceptance snapshots credit value, margin/overhead, derived zero-charge state and accepted hold. Successful SDK costs across linked chunks/fallback are summed before conversion, including potentially billed invalid output before eventual success. Failed SDK calls and terminal failed/cancelled work remain business costs; successful scenes remain charged. Saving the result/asset and settling FIFO consumption occur atomically, releasing unused balance/value lots once. Explicit local-parser completion, CSV import and valid cache hits do not invent AI analysis costs. Missing/incomplete metering retains a paid hold in REVIEW; zero-charge unknown cost remains null. Paid SDK dispatch requires rate/start metering; missing configuration is not an overload retry.

GET /admin/credits/usage-reservations?status=REVIEW&page=1 is SUPERADMIN-only, private/no-store, at most 50 rows; status accepts REVIEW/RESERVED/SETTLED/RELEASED/ALL, page 1–10000. POST /admin/credits/usage-reservations/:reference/reconcile takes {providerCostInr: decimalString, note: string, requestId: UUID}, for REVIEW only. Cost is nonnegative with up to eight decimals; note is 3–500 characters. Wallet-locked reconciliation uses the original policy/hold and records actor/source/audit; unchanged UUID retries are idempotent and changed replays conflict. There is no automatic review expiry or retrocharge after supplier invoice edits. Supplier Finance reconciliation and customer credit settlement are separate actions. Costs above holds are business costs, flagged CAPPED_AT_RESERVATION.

## 2D Studio projects (signed-in owner)

**2D Studio switch.** Every route below runs `Studio2dEnabledGuard` after the user guard: it answers 403 `{ code: 'STUDIO_DISABLED' }` unless the public web settings key `enable2dStudio` is exactly `true` (Super Admin → App Settings → Studio availability → 2D Studio; read on every request, default off). Turning it off keeps all data.

Saved projects for the web 2D Studio (`Studio2dProject`). Like 3D Studio, the whole project is one JSON `document` with a `revision`. Migration `20261108090000_studio_2d_project_document` added `aspectRatio`, `document` and `revision`, moved each project's rows from the old `Studio2dScene` table into the document (in `sortOrder` order; names trimmed to 80 characters, a blank name becomes "Scene N", lengths converted to seconds and clamped to 1–600), removed `width`, `height` and `fps` (every old resolution was 16:9) and dropped `Studio2dScene`. Project ids stay integers and are kept. The migration stops with an error, changing nothing, if any old scene row has `canvasData`, which the old editor never saved. Every route requires a user session and only touches the caller's own projects; another user's project is reported as 404 `PROJECT_NOT_FOUND`. Responses are `private, no-store`.

| Route | Behavior |
| --- | --- |
| `GET /studio-2d/projects` | The caller's projects, newest first: id, name, aspectRatio, revision, createdAt, updatedAt (no document). |
| `POST /studio-2d/projects` | `{ name (1–80), aspectRatio ('16:9', '9:16', '1:1') }`. Creates a project with one five-second scene and returns it with its document. 409 `PROJECT_LIMIT` when the user is at the limit. |
| `GET /studio-2d/projects/:id` | The project with its document and `limits: { maxSceneSeconds, maxObjectsPerScene, maxAudioClips, maxCameraShots }` from the `studio-2d` runtime settings (the editor uses them to let a dragged clip lengthen a scene and to stop adding or pasting at the same counts the server checks on save). A non-numeric id is 400. |
| `PUT /studio-2d/projects/:id` | Saves the whole `{ document, revision }`, optionally with `name` and `aspectRatio`. Applied only when `revision` equals the stored revision, which then increases by one; otherwise 409 `REVISION_CONFLICT` with `currentRevision`. 413 `DOCUMENT_TOO_LARGE`; 400 `INVALID_DOCUMENT` with the failing `path`; 400 `PICTURE_UNAVAILABLE` with `assetIds` when a picture object points at anything but a 2D picture of the Library (not a draft) or of the project owner's My Assets; retired Library pictures and deleted own pictures stay usable; 400 `AUDIO_UNAVAILABLE` with `assetIds` under the same rule for audio objects, in the shared Audio area. |
| `PATCH /studio-2d/projects/:id` | `{ name }` rename; also increases the revision. |
| `DELETE /studio-2d/projects/:id` | Deletes the project. |

**Document (version 1).** `{ version: 1, scenes: [{ id, name, duration, tracks, objects, camera?, transition? }] }`: 1 to `maxScenesPerProject` scenes with unique ids (letters, digits, `_`, `-`, up to 40), names of 1–80 characters and lengths from 1 second to the configured scene length limit (`maxSceneMinutes`, default 10 minutes, at most 60). The web editor sets a scene's `duration` to where its last clip ends (one second when empty); the server only checks the range. `objects` (optional in older documents, stored as `[]`) holds up to `maxObjectsPerScene` canvas objects with unique ids. `tracks` (up to `maxObjectsPerScene`) are timeline layers listed back to front, each `{ id, name, hidden, locked }`; every object has a `trackId` naming one of them, objects are drawn by their track's position (later tracks on top), hiding or locking a track applies to all its objects, and clips on the same track must not overlap in time (touching is allowed; otherwise 400 `INVALID_DOCUMENT` at the later clip's `start`). A scene saved without `tracks` gets one track per object in list order (id `t_<objectId>`, the object's name), the object's `hidden`/`locked` move to its track and the object's own flags become `false`. Every object has id, `kind` (`shape`, `text`, `picture` or `audio`), name (1–80), booleans `hidden` and `locked`, `trackId` and `start`/`end` (when it is on screen or plays, in seconds from the start of its scene: `0 ≤ start`, `end ≤` the scene's duration, at least 0.1 s apart; missing values, as in documents saved before timing existed, become `0` and the scene's duration). Visual objects (all but `audio`) also have `x`/`y` (its centre, −10,000 to 10,000 design pixels; the design size is 1920×1080, 1080×1920 or 1080×1080 by aspect ratio), `width` (1–10,000), `rotation` (−360 to 360 degrees), `opacity` (0–1) and boolean `flipX`, plus optional motion: `to` (state B: `x`/`y` like the centre, `scale` 0.01–100 as a multiple of the object's own size, `rotation` −360 to 360, `opacity` 0–1) and `path` (`true` makes the object move from its own state to `to` over its clip; it requires `to`). Each is stored only when given (`path` only when `true`), so `to` is kept while the path is off. Optional `enter` and `exit` (`{ effect, duration }`, stored only when given) are the clip's entrance at its start and exit at its end: `effect` is one of `fade`, `pan-left`, `pan-right`, `drift`, `zoom`, `bounce-down`, `bounce-left` and `duration` is 0.1–5 seconds (the web editor plays each over at most half of the clip). Shapes add `shape` (`rect`, `ellipse`), `height` (1–10,000) and `fill` (`#rrggbb`, stored lower-case). Text adds `text` (1–500 characters; line breaks allowed, other control characters refused), `fontSize` (8–400), `fontWeight` (`normal`, `bold`), `align` (`left`, `center`, `right`) and `color`; text has no height (it follows from wrapping at `width`). Pictures add `assetId` (the UUID of a 2D picture in the asset library below, from the Library or the owner's My Assets) and `height` (1–10,000); the picture is stretched to `width` × `height`. An optional `camera: { shots: [{ id, start, end, path, from, to }] }` is the scene's camera track: up to `maxCameraShots` clips with unique ids that do not overlap (touching is allowed), each inside the scene (`start`/`end` like object timing, at least 0.1 s); `from` (frame A) and `to` (frame B) are `{ x, y, zoom }` with `x`/`y` the point looked at (−10,000 to 10,000 design pixels) and `zoom` 1–10 (1 shows the whole frame); with `path` true the camera moves from A to B over the clip, otherwise it stays on A; outside the clips the whole frame is shown. Clips are stored sorted by start, and a scene saved without `camera` is stored without it. Optional booleans `camera.hidden` (the camera is off: the whole frame shows, clips are kept) and `camera.locked` (the editor does not change its clips) are stored only when `true`. An optional `transition: { type, duration }` sets how the scene begins: `type` is `fade` (through black from the scene before; the web export fades the scene before out over the first half and this scene in over the second, and the first exported scene fades in from black) and `duration` is 0.2–3 seconds; scene times and lengths do not change, and a scene saved without it is stored without it. Audio objects sit on tracks like the others and have no position or size: they add `assetId` (a file of the shared Audio area: Library, not a draft, or the owner's own audio), `offset` (0–21,600 s, where in the file the clip starts), `sourceDuration` (0.1–21,600 s, the file's length; `offset + (end − start)` must not exceed it) and `volume` (0–1). A track holds audio objects or visual objects, never both (400 `INVALID_DOCUMENT` at the first visual object's `trackId`); a hidden audio track is muted. A scene may hold at most `maxAudioClips` audio objects, which also count towards `maxObjectsPerScene`. The server rebuilds the document from these fields only, so unknown fields are dropped. Keyframes are not part of the document yet.

**Limits** are the runtime section `studio-2d` (`backend_settings.studio2d`, Super Admin through `/admin/config/studio-2d`; the admin app's 2D Studio page): `maxProjectsPerUser` 50 (at most 10,000), `maxScenesPerProject` 50 (at most 200), `maxObjectsPerScene` 100 (at most 500), `maxCameraShots` 50 (at most 500), `maxAudioClips` 20 (at most 100; audio objects per scene), `maxDocumentKb` 90 (at most 95, because the API's JSON body limit is 100 KB), `maxSceneMinutes` 10 (at most 60; saves with a longer scene get 400 `INVALID_DOCUMENT` at that scene's `duration`), for picture uploads `maxPictureFileMb` 5 (at most 20, the upload transport cap) and `maxPictureSide` 4096 pixels (at most 8192), and per user for My Assets `maxUserFolderDepth` 2 (at most 10), `maxUserFolders` 100 (at most 1,000), `maxUserAssets` 500 (at most 10,000) and `maxUserStorageMb` 500 (at most 100,000).

### 2D Studio asset library

One library system for the Super Admin's **Library** and each user's **My Assets** (`AssetFolder` and `Asset`, migration `20261110090000_asset_library`). A row with `ownerId` null belongs to the Library; otherwise it belongs to that user. Every row has an area (`space`): `STUDIO_2D`, `STUDIO_3D` or `AUDIO`. `STUDIO_2D` and `AUDIO` have routes (the Audio area is described [below](#audio-area-shared-by-2d-and-3d-studio)); the 3D area is planned. Files have a `kind` (`IMAGE` in the 2D area, `AUDIO` in the Audio area; `VIDEO` exists in the schema without uploads yet) and pictures an `imageRole` (`BACKGROUND` covers the frame, `PROP` is placed at its size). The migration replaced the old admin-only `Asset2d` table: its pictures kept their ids (so project documents did not change) and moved into Library folders Backgrounds and Props, with each old category as a child folder.

**Folders.** Any tree: a Library folder can nest 10 levels, a user folder `maxUserFolderDepth` levels, and a user has at most `maxUserFolders` folders. Sibling names are unique without case (409 `FOLDER_NAME_TAKEN`, enforced by a unique index on owner, area, parent and lower-case name). A folder cannot move into itself or one of its folders (400 `FOLDER_CYCLE`); a move or create past the depth gets 400 `FOLDER_TOO_DEEP` with `limit`; 409 `FOLDER_LIMIT` with `limit`. Only empty folders can be deleted (409 `FOLDER_NOT_EMPTY`; retired Library files count as content). Parents and files must be in the same library and area; a folder of another library answers 404 `FOLDER_NOT_FOUND`.

**Files.** Library uploads start as drafts; users see published Library files only, and folders with no published file inside are left out of the user view. Retiring removes a file from the Library but keeps it available to projects that use it; only drafts can be deleted for good (with the stored file). A user's upload is usable at once; deleting it hides it and takes it out of its folder, but the stored file stays so projects using it keep working (cleaning those files up is a known gap). Uploads count toward `maxUserAssets` (409 `ASSET_LIMIT`) and `maxUserStorageMb` (409 `STORAGE_LIMIT`), both with `limit`. Files are stored through `StorageService` under `assets/<area>/image/` (pictures) or `assets/audio/audio/` (audio); storage locations are never returned. Each area keeps its own folders, files and user limits: a 2D folder cannot hold audio and an audio folder cannot hold pictures (the other area's folder answers 404 `FOLDER_NOT_FOUND`), a picture upload into the Audio area or an audio upload into the 2D area is refused with 400 `WRONG_AREA`, and each area's file route serves only its own files.

A picture upload is checked on the server from the file's bytes (the file name and browser content type are ignored): only PNG, JPEG and WebP are accepted (400 `UNSUPPORTED_PICTURE`; 400 `INVALID_PICTURE` when the header is damaged), the file must be within `maxPictureFileMb` (413 `FILE_TOO_LARGE`) and its longest side within `maxPictureSide` (400 `PICTURE_TOO_BIG` with `width` and `height`). The pixel size is read from the header and stored. SVG and GIF are not accepted.

A file in a response is `{ id, kind, imageRole, name, tags, folderId, width, height, durationMs, fileSize }`; admin responses add `status`, `contentType`, `fileSha256`, `originalName`, `createdAt`, `updatedAt`, `publishedAt`. A folder is `{ id, parentId, name, sortOrder, coverVersion }` (`parentId` null at the top level; `coverVersion` changes with every new cover picture and is null without one, when the editor draws a default card). Covers are set by the Super Admin on Library folders (migration `20261111090000_asset_folder_cover`), checked like picture uploads, stored under `assets/<area>/folder-cover/`; a replaced or removed cover's file is deleted, and so is the cover of a deleted folder.

| Route | Behavior |
|---|---|
| `GET /studio-2d/library` | Signed-in user, behind the 2D Studio switch. The 2D Library as `{ folders, assets }`: published files and the folders that lead to them. `private, no-cache`. |
| `GET /studio-2d/library/folders/:id/cover` | The cover picture of a Library folder (404 `COVER_NOT_FOUND` without one, 404 `FOLDER_NOT_FOUND` for other folders). The editor adds `?v=<coverVersion>`, so a cached cover is replaced by a new URL; a served cover is `private, max-age=86400, immutable`, errors `private, no-store`. |
| `GET /studio-2d/my-assets` | The user's own 2D folders and files (not deleted). |
| `POST /studio-2d/my-assets` | Multipart: `file`, optional `imageRole` (`BACKGROUND`/`PROP`, default `PROP`; the editors no longer ask for it or use it), `name` (1–80), optional `folderId` (one of the user's folders) and `tags` (comma-separated, up to 10 of up to 30 characters, stored lower-case without duplicates). 400 `FILE_REQUIRED`, `NAME_REQUIRED`, `INVALID_TAGS`. |
| `PATCH /studio-2d/my-assets/:id` | Optional `name`, `imageRole`, `tags`, `folderId` (`null` = top level). 404 `ASSET_NOT_FOUND` for files that are not the user's. |
| `DELETE /studio-2d/my-assets/:id` | Deletes the user's file as described above. |
| `POST /studio-2d/my-folders` | `{ name (1–60), parentId? }`. |
| `PATCH /studio-2d/my-folders/:id` | Optional `name` and `parentId` (`null` = top level); moving takes everything inside along. |
| `DELETE /studio-2d/my-folders/:id` | Deletes an empty folder. |
| `GET /studio-2d/assets/:id/file` | A Library file that is not a draft, or one of the user's own files (deleted included). 404 `ASSET_NOT_FOUND` otherwise. A served file is `private, max-age=86400, immutable` (a file never changes); errors are `private, no-store` so a passing failure is never kept by the browser. |
| `GET /admin/studio-2d/library` | Super Admin (origin, admin session and Super Admin guards). Every Library folder and file, drafts and retired included. |
| `POST`, `PATCH`, `DELETE /admin/studio-2d/folders[/:id]` | Library folders, same body and rules as the user folder routes. |
| `POST`, `DELETE`, `GET /admin/studio-2d/folders/:id/cover` | Set or replace (multipart `file`, same checks and errors as picture uploads), remove, or preview a Library folder's cover; set and remove return the folder. |
| `POST /admin/studio-2d/assets` | Upload into the Library, same fields as the user upload; returns the draft. |
| `PATCH /admin/studio-2d/assets/:id` | Rename, change role or tags, move. |
| `POST /admin/studio-2d/assets/:id/publish` | Publishes a draft or a retired file again. |
| `POST /admin/studio-2d/assets/:id/retire` | Retires a published file (409 `NOT_PUBLISHED` otherwise). |
| `DELETE /admin/studio-2d/assets/:id` | Deletes a draft and its stored file (409 `NOT_DRAFT` otherwise). |
| `GET /admin/studio-2d/assets/:id/file` | Any Library file, drafts included, for the admin preview. `private, no-store`. |

### Audio area (shared by 2D and 3D Studio)

The `AUDIO` area of the same asset library: a Super Admin audio Library and each user's own audio, used by 2D Studio now and meant for 3D Studio too (3D's older `UserAudio` library still has its own routes until it moves in). The routes, rules and responses are those of the 2D asset library above, with these differences:

- **Switch.** User routes are behind sign-in and `AudioLibraryEnabledGuard`: open while `enable2dStudio` or `enable3dStudio` is on, otherwise 403 `STUDIO_DISABLED`.
- **Upload.** Multipart `file`, optional `name` (0–80; empty uses the file name without its extension), optional `folderId`, `tags` and `durationMs` (integer 0–21,600,000: the length measured by the uploader's browser, stored for lists only and never trusted for anything else; missing means unknown). No `imageRole`. The format is recognised from the file's bytes: WAV (`RIFF`/`WAVE`) or MP3 (ID3 tag or MPEG frame sync), else 400 `UNSUPPORTED_AUDIO`; the file must be within `maxAudioFileMb` (413 `FILE_TOO_LARGE`; the transport refuses anything over 50 MB). 400 `FILE_REQUIRED` without a file.
- **Limits.** Runtime section `audio-library` (Super Admin → Audio Library): `maxAudioFileMb` (default 20, 1–50) and, for each user's own audio, `maxUserFolderDepth` (2, 1–10), `maxUserFolders` (100, 1–1,000), `maxUserFiles` (200, 1–10,000; 409 `ASSET_LIMIT`) and `maxUserStorageMb` (500, 1–100,000; 409 `STORAGE_LIMIT`). They are separate from the 2D My Assets limits. Folder covers in the Audio area are pictures with the 2D picture limits.

| Route | Behavior |
|---|---|
| `GET /audio-library/library` | The audio Library as `{ folders, assets }`: published files and the folders that lead to them. `private, no-cache`. |
| `GET /audio-library/library/folders/:id/cover` | A Library audio folder's cover, cached as in the 2D area. |
| `GET`, `POST /audio-library/my-audio` | The user's own audio folders and files; upload as above. |
| `PATCH`, `DELETE /audio-library/my-audio/:id` | Rename, change tags, move (`folderId`), or delete (soft delete, as in the 2D area). |
| `POST`, `PATCH`, `DELETE /audio-library/my-folders[/:id]` | The user's audio folders. |
| `GET /audio-library/files/:id` | A published or retired Library audio file or one of the user's own (deleted included); files of other areas answer 404. Served `private, max-age=86400, immutable`, errors `private, no-store`. |
| `GET /admin/audio-library/library`, `/folders`, `/folders/:id/cover`, `/assets`, `/assets/:id/publish`, `/assets/:id/retire`, `/assets/:id/file` | Super Admin management, same as `/admin/studio-2d` but for audio (uploads start as drafts; covers use picture uploads). |

Verification: the asset library PostgreSQL + HTTP suite covers the switch (either studio), admin upload, draft visibility, publish, retire, the file route and its cache header, covers, area separation (audio not in the 2D lists, pictures refused by the audio routes, audio folders refused by 2D uploads), user privacy, the separate audio limits (file count, folder depth, file size), soft delete and invalid uploads; the settings ranges have unit tests. No migration is needed: the `AUDIO` area and kind were created by `20261110090000_asset_library`. Not exercised against real storage or in a browser.

Verification: unit tests for the document rules and limits (`src/studio-2d/project-document.spec.ts`), the switch guard, the routes (`src/studio-2d/studio-2d.http.spec.ts`) and the settings ranges, plus a PostgreSQL + HTTP suite (`src/studio-2d/studio-2d.integration.spec.ts`) with the real user guard and token service covering sign-in, the switch, create/list/open/save (including shape and text objects), the revision conflict, rename, delete, privacy between users, invalid input and the admin limits (including objects per scene), and saving pictures (published and retired Library pictures and the owner's own files, deleted ones included, accepted; drafts, unknown ids and other users' files refused) and saving audio objects (published and retired Library audio and the owner's own audio accepted; drafts, unknown ids, other users' audio and pictures refused with `AUDIO_UNAVAILABLE`); audio object rules (no visual fields, file length, volume, no mixing with visual objects on a track, limit) are in `project-document.spec.ts`; object timing (defaults, rounding, limits) is covered in `project-document.spec.ts`. The asset library has unit tests for the header reader (`src/studio-2d/picture-info.spec.ts`; the JPEG reader was also checked against a real JPEG with EXIF data) and a PostgreSQL + HTTP suite with in-memory storage (`src/studio-2d/asset-library.integration.spec.ts`) for sign-in and the switch, admin folders and uploads, draft and empty-folder visibility, publish, retire, delete, folder name uniqueness, cycles, depth and count limits, privacy between users, user file and storage limits, soft delete and invalid input. Migration `20261110090000_asset_library` was applied to the disposable `_test` database after inserting sample pictures of every status with and without categories (they landed in the expected folders with their ids), and `prisma migrate diff` against that database reports no difference from the schema; neither picture migration has been applied to the application database. The migration was applied to a disposable `_test` database with old-shape rows (scene order, trimming, blank names, clamping, kept `updatedAt`) and its `canvasData` stop was checked; it has not been applied to the application database.

## 3D asset library (Super Admin upload, signed-in read)

Backend for the planned 3D studio's asset library: immutable uploaded versions of characters, animation clips, props and environments (`Asset3d`, migration `20261103120000_assets_3d`). The admin app has an upload and library page (`/assets-3d`) and the web 3D Studio reads the catalog. Models are validated against the draft specification in the private 3D asset documents (shared skeleton, sockets, face morph targets, budgets).

**Super Admin** (`admin/assets-3d`, origin + admin session + Super Admin guards; responses are `no-store`):

| Route | Behavior |
| --- | --- |
| `POST /admin/assets-3d` | Multipart: `file` (.glb, required), optional `thumbnail` (PNG/JPEG/WebP, ≤512 KB) and text fields `type` (`CHARACTER`, `ANIMATION`, `PROP`, `ENVIRONMENT`), `name`, optional `slug`, `category`, comma-separated `tags`, and `placement` (`scene`, `attachable`, `both`; props only). Saves a **draft**; the same slug uploads as the next version. |
| `GET /admin/assets-3d?type&status&page` | Paged list (50 per page) with each asset's saved validation checks. |
| `GET /admin/assets-3d/:id` · `/file` · `/thumbnail` | Detail, model bytes and thumbnail, including drafts. |
| `POST /admin/assets-3d/:id/publish` · `/retire` | Draft/retired → published; published → retired. |
| `DELETE /admin/assets-3d/:id` | Drafts only; the stored files are removed. |

An upload is rejected before anything is stored when the file is not a self-contained glTF 2.0 `.glb` (external or data-URI buffers/images and unsupported required extensions are refused), exceeds the per-type size limit (413 `FILE_TOO_LARGE`), or fails a check (400 `ASSET_INVALID` with the `checks` list). Error bodies carry a machine-readable `code`. Checks that block: file size, triangles, materials, largest texture (an unmeasurable image is rejected), and for characters the 65 `mixamorig*` skeleton bones, five `socket_*` nodes and 17 face morph targets; animation files must have no mesh, the skeleton nodes and uniquely named snake_case clips. Height and ground level only warn. The parser reads the glTF JSON and image headers, never decodes meshes or textures; the in-place animation check is not implemented.

**Signed-in users** (`assets-3d`, user session): `GET /assets-3d?type` returns the latest **published** version of each asset, `GET /assets-3d/:id` one version, and `/file` and `/thumbnail` its bytes (`private, max-age=86400, immutable`, since a version never changes; errors are `private, no-store`, so a passing failure is never kept by the browser). Drafts are never visible. A retired version leaves the catalog but stays readable by id so projects that already use it keep working. Storage locations are never returned.

Files are stored through `StorageService` under `3d-assets/<type>/<slug>/v<N>/` with the normal tracked-upload receipt. Storage cleanup only collects `audio-stories/` and `temp/`, so these objects are not garbage-collected. Deleting a draft removes its files; a failed upload leaves no row but could leave an object after a crash.

**Limits** are the runtime section `assets-3d` (`GET/PATCH /admin/config/assets-3d`, Super Admin, stored under `backend_settings.assets3d`): `maxCharacterFileMb` 5, `maxAnimationFileMb` 1, `maxPropFileMb` 1, `maxEnvironmentFileMb` 15 (each at most 64, the transport cap), `maxCharacterTriangles` 30,000, `maxPropTriangles` 5,000, `maxEnvironmentTriangles` 150,000 and `maxTextureSize` 2,048 (at most 8,192). Values are the draft proposals, not tuned numbers. The admin app edits them on its 3D assets page through the existing runtime-section panel.

Verification: unit and in-memory HTTP tests (`src/assets-3d/`, `src/settings/assets-3d-settings.spec.ts`) cover the parser, checks, version/status rules, multipart handling, validation and guard configuration, and the parser was run on generated and Mixamo-converted `.glb` files. They use fake database and storage objects: the migration, live storage and real Super Admin sessions have not been exercised.

## 3D Studio projects (signed-in owner)

**3D Studio switch.** The user routes below, `/user-audio` and the signed-in asset catalog (`/assets-3d`, not the admin routes) run `Studio3dEnabledGuard` after the user guard: they answer 403 `{ code: 'STUDIO_DISABLED' }` unless the public web settings key `enable3dStudio` is exactly `true` (Super Admin → App Settings → Studio availability → 3D Studio; read on every request, default off). Turning it off keeps all data.

Saved projects for the web 3D Studio editor (`Studio3dProject`, migration `20261103180000_studio_3d_projects`). Every route requires a user session and only ever touches the caller's own projects; another user's project is reported as 404. Responses are `private, no-store`.

| Route | Behavior |
| --- | --- |
| `GET /studio-3d/projects` | The caller's projects, newest first: id, name, aspectRatio, revision, createdAt, updatedAt (no document). |
| `POST /studio-3d/projects` | `{ name (1–80), aspectRatio ('16:9', '9:16', '1:1') }`. Creates a project with one empty scene. 409 `PROJECT_LIMIT` when the user is at the limit. |
| `GET /studio-3d/projects/:id` | The project with its document. |
| `PUT /studio-3d/projects/:id` | Saves the whole `{ document, revision }`, optionally with `name` and `aspectRatio`. Applied only when `revision` equals the stored revision, which then increases by one; otherwise 409 `REVISION_CONFLICT` with `currentRevision`. 413 `DOCUMENT_TOO_LARGE`; 400 `INVALID_DOCUMENT` with the failing `path`. |
| `PATCH /studio-3d/projects/:id` | `{ name }` rename; also increases the revision. |
| `DELETE /studio-3d/projects/:id` | Deletes the project. Library audio belongs to the user and is not deleted (removed library files that only this project used are cleaned up later, see below). |

**Document (version 1).** `{ version: 1, scenes: [{ id, name, objects, shots }] }`. Objects carry id, asset id (UUID), kind (`CHARACTER`, `PROP`, `ENVIRONMENT`), name, position/rotation/scale, animation blocks (`animationAssetId`, name, start, duration), expression (`neutral`, `happy`, `sad`, `angry`, `surprised`), blink, hidden, locked and attachments on the sockets `hand_l`, `hand_r`, `head`, `torso`, `back`. Shots carry a preset (`wide`, `medium`, `closeup`), an optional character `targetId` in the same scene, start and duration. Audio blocks (`scene.audio`, optional in older documents) carry an `audioId` that must be a file in the caller's audio library (a removed one is accepted, since its clips stay), a name, start, duration and an optional character `speakerId` whose mouth follows the clip. The server rebuilds the document from these fields only (unknown fields are dropped), checks types, ranges (positions ±1000 m, scale 0.01–100, times 0–3600 s, blocks at least 0.5 s), unique ids, that blocks and shots do not overlap on a track and that only characters have animations or attached props. Asset ids are not checked against the catalog; reading a draft or missing asset still fails at the asset routes.

**Limits** are the runtime section `studio-3d` (`backend_settings.studio3d`, Super Admin through `/admin/config/studio-3d`): `maxProjectsPerUser` 50 (at most 10,000), `maxScenesPerProject` 20 (at most 100), `maxObjectsPerScene` 100 (at most 500), `maxDocumentKb` 90 (at most 95, because the API's JSON body limit is 100 KB), `maxAudioFileMb` 10 (at most 64, the upload transport cap) and `maxAudioFilesPerUser` 200 (at most 10,000; files in a user's audio library, removed files still used by a timeline included; it replaces the earlier per-project `maxAudioFilesPerProject`, whose saved value, if any, is no longer read). The web editor also caps scenes and objects in the browser; those caps are not authoritative.

Verification: unit tests for the document rules (`src/studio-3d/project-document.spec.ts`) and a PostgreSQL + HTTP suite (`src/studio-3d/studio-3d.integration.spec.ts`) with the real user guard and token service, covering sign-in, create/list/open/save, the revision conflict, rename, privacy between users, invalid input, and the audio library: upload and streaming, one file used by two projects, another user unable to read, delete or use it, usage by project and scene, removing a used file (hidden, still streaming, still savable), restore, cleanup after the grace period and not before, immediate deletion of an unused file, a project deletion leaving the library alone, and importing Audio Studio audio (a scene line and a whole-story file copied, the same recording imported again returning the same file and restoring it, a non-audio source refused, another user's audio not found, unknown fields refused, the source file untouched) (storage is faked in memory). The new migrations were applied to a disposable `_test` database (the library migration was checked to copy an existing project file into the library with the same id, location and owner) and the full backend suite passed against it; they have not been applied to the application database.

### Audio library (signed-in owner)

One library per user (`UserAudio`, migration `20261104150000_user_audio_library`), shared by all of their 3D projects. Every route requires a user session and only touches the caller's own files; anything else is 404 `AUDIO_NOT_FOUND`. Item fields: id, name, contentType, size, sourceType (`UPLOAD`, `SCENE_AUDIO`, `STORY_AUDIO`), createdAt.

| Route | Behavior |
| --- | --- |
| `GET /user-audio` | The library (files not removed), oldest first. `private, no-store`. |
| `GET /user-audio/removed` | Removed files kept because a timeline still uses them, newest removal first, each with `deletedAt` and `usage`. |
| `POST /user-audio` | Multipart `file`. Only WAV and MP3, recognised from the file's bytes; the name comes from the file name without folders or extension. 413 `FILE_TOO_LARGE`, 400 `UNSUPPORTED_AUDIO`, 409 `AUDIO_LIMIT`. Stored under `user-audio/user-<id>/`. |
| `POST /user-audio/import` | JSON `{ source, id }`: `scene` with a `SceneAudio` id (one generated line) or `story` with an `AudioAsset` id of type `COMBINED_AUDIO` or `SINGLE_VOICE`. Only the caller's own stories; anything else is 404 `AUDIO_SOURCE_NOT_FOUND`. The file is **copied** into the library (same checks and limits as an upload), so later Audio Studio history deletion or cleanup never affects it; the source is never modified or deleted. Importing the same recording again returns the existing file and brings it back if it was removed. Name: `Story · <line> · <speaker>` or the story title. |
| `GET /user-audio/:id` | The file's bytes (`private, max-age=86400, immutable`; errors are `private, no-store`), also for removed files, because timelines that use them keep playing. |
| `GET /user-audio/:id/usage` | `[{ projectId, projectName, scenes: [{ id, name }] }]`: every saved project scene whose audio track uses the file. |
| `DELETE /user-audio/:id` | Used by a saved timeline: hidden from the library and kept (`{ removed: true, kept: true, usage }`); the clips keep playing and exporting. Unused: the row and file are deleted now (`kept: false`). |
| `POST /user-audio/:id/restore` | Brings a removed file back into the library. |

**Removed files.** A removed file that no saved timeline uses any more is deleted 24 hours after its removal, so an undo in an open editor can still bring the clip back. The check runs when the user lists their library or removed files, or deletes a project; it is per user and there is no background job, so a removed, unused file of a user who never returns stays in storage. Removal and that cleanup lock the file row; a project save locks the files it uses (`FOR SHARE`) in the same transaction as the write, so a save and a removal can never leave a clip pointing at a deleted file. Removed files still count towards the library limit.

