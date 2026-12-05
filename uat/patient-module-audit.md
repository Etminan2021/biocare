# Original BioCare patient app: module review and release acceptance

Scope is the original two web app entry points `app.html` / `patient-app.html`,
their shared assets and in-repository backend handlers. Not a new app. “Source”
means implementation is present, not provider availability or approval to go live.
Tests use only synthetic identities and records. No production calls, writes,
fees or clinic data are part of this review.

| Area | Source evidence and change | Remaining acceptance / scope |
|---|---|---|
| Authentication and registration | Real Supabase email/phone auth forms, OTP, verify, password flow, guest browsing; new patient-session epoch rejects pending reads across account switches, including re-login to the same identity. | Verify actual OTP and recovery routes + resend, signed-out iPhone and reset. Nafath is a disabled placeholder; do not imply government identity integration. |
| My Profile | Real profile select/upsert; immutable captured patient ID, stale-result rejection, mismatched returned identity rejected, failed-load retry, no save before successful read. | Validate grants/RLS for two synthetic owners on isolated Supabase; check keyboard and accessibility on iPhone. |
| My Appointments | Added owner-scoped read-only list from the existing order/booking-details relation, shows requested calendar date and exact request state. No appointment simulated or confirmed by the app. | Verify relation RLS and a genuine synthetic booking, date/period display and closure. Reschedule/cancel remain unavailable without an aligned slot, billing and operational process. |
| Orders and visit tracking | Existing authenticated order lookup/history/request adapters, now isolate results and periodic refresh by authenticated identity; location buttons bind to the specific rendered order, not row index. Home request retains existing account-scoped RPC. | Verify active staff sharing during a synthetic visit and automatic expiry after completion; measure unavailable/provider cases. Do not advertise home service availability without operations approval. |
| Map and geolocation | Staff map obtains no third-party assets until opt-in and only sends rounded coordinates. A delayed geolocation callback cannot carry a previous form/account's pin into the current request. WhatsApp draft after successful home booking includes the tracking number only, not address, exact pin or phone. | Verify mobile permission and deny flow, managed mapping supplier/consent requirements, operational availability and staff controls. |
| In-app notifications | Header now calls the installed adapter rather than the initial placeholder; reads tied to active patient and private modal cleared on sign-out/change. | Delivery worker and Web Push VAPID key are not verified; confirm on actual iOS installed PWA or leave push unset. |
| Catalog / packages / offers / favorites | Catalog-backed search, details and prices, offers filters, CMS overrides and local favorites. Existing exact CBC visibility protection preserved; no catalog or historical cart record deleted. | Compare authoritative price catalog, active offers and branch eligibility to backend; favorites are local, not synced per account. |
| Cart and booking | Saved usable cart survives; invalid browser JSON can no longer prevent app boot; stopped rewriting unused local fake session/family/booking records. Existing clinic booking RPC and validated date/period, request vs confirmation semantics unchanged. | Verify authoritative price recalculation, availability, duplicate submission handling, cancellation and missed visit policy with LIS. |
| PayTabs, installments and payment methods | Original adapters and candidate callback fixes are handled in separate payment review; no changes to providers in this review. | Validate sandbox checkout, callbacks independent of browser return and correct currency, amount, replay and reconciliation before enabling any paid provider. Do not treat a visible method as active. |
| Results and report access | Private owner-only report work in #16; current patch does not deploy or replace it. Old report-link cohort remains separately unverified. | Verify Auth gateway, LIS signing/consent checks and second-account/revocation acceptance on iPhone. Secure PDF export and old link retirement are not claimed. |
| Saleem | Catalog-based local advice/routing and urgent-phrasing regression tests. No authoritative remote AI or attachment upload is in this checked-in script. | Clinical review of taxonomy and responses; actual attachment pathway, approved knowledge and escalation require an explicit audited service. |
| Consultations / conversations / virtual clinic / referrals | Consultation entries, CMS switches and outbound service links exist; no independent consultation visit engine is established by these links. | Verify configured clinical-provider route, availability, real practitioner workflow, consent and retention; do not send synthetic or real appointments to third parties without the approved isolated route. |
| Family and prescriptions / refills | Existing honest stubs; no synthetic dependents or prescriptions presented as records. | Add authorized guardian/dependent relationship and revocation with audited rules first; prescribing requires licensed workflow and source. Not simulated in production. |
| CMS / public site / content | Admin, intro video, service links, branch page, content/visibility controls, and support entry points present. Testimonials/jobs/blogs and app appearance/language options include placeholders. | Confirm permissions and branch/copy, publish controls, rollback, accessibility, English content completeness and verified public contacts. |
| PWA / privacy / social routes | Both entry points and service worker now use matching asset versions. Staff/patient clinical data stays out of the public offline allowlist. TikTok route and policy pages retained. | Install/relaunch offline and from home screen on Safari; verify approved privacy/contact content and real social-provider eligibility separately. |

## Local verification
- With Node 24 and the same embedded PostgreSQL dependency used by the
  result-approval tests: `node --test tests/*.cjs tests/*.mjs`.
- New VM regressions use exact application scripts for two sessions and delayed
  responses, appointment filtering, drawer/header notifications, stored cart
  recovery and owner-matched opt-in team maps. The auth and PostgREST transport
  are synthetic adapters, not hosted UAT.
- Prior releases remain separate: #14 foundation, #16 private report and the
  payment review. Do not promote this branch until the current owner-authorized
  isolated environment verifies booking + notifications + actual auth.

## Follow-up: open order list reconciliation
- An open order list now reflects new, changed and removed orders, including report-button availability, without closing and reopening the screen. Polls do not overlap, temporary failures keep the previous list, and a report already opening is not interrupted by a refresh. Auth scope continues to use the current patient-session epoch.
- Three targeted synthetic tests cover the order lifecycle, polling, and invalidation. This change does not alter booking, result signing, provider behavior, or payment.
