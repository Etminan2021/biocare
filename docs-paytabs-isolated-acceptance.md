# Biocare PayTabs: release and test acceptance

The deployed checkout creator previously accepted the old GitHub Pages browser origin only. The original patient app on biocaredx.com needs PayTabs creation and callback code deployed together from this source after isolated acceptance.

## Isolated setup

- Use a separate, approved Supabase Free project with synthetic records only. Do not import production records, credentials or Vault contents.
- Use PayTabs Dashboard **Test Profile** credentials only. Keep them in the isolated Edge function's server-side environment; do not post them in GitHub, the browser code, chat, or test output. The app cannot determine the type of a profile ID by its number. Confirm the label in the merchant dashboard before creating any session.
- Set PAYTABS_MODE=test and PAYTABS_TEST_PROFILE_ID, PAYTABS_TEST_SERVER_KEY, PAYTABS_TEST_BASE_URL, PAYTABS_TEST_APP_URL and PAYTABS_TEST_CATALOG_URL. The catalog must point to an immutable commit of the original catalog. The test callback is derived from the isolated Supabase project URL, never the production host. Configure exactly the test site's origin. The original production host cannot run in test mode.
- Apply the partial unique index before testing checkout initiation. It serializes duplicate attempts; do not delete historic payments to resolve a conflicting row. The launch check must show zero bookings with multiple active PayTabs payments, or these need finance reconciliation before applying the migration.
- In live mode, keep the existing server-side Vault and endpoint configuration. Do not start with real payments until browser acceptance passed in a Test Profile and the release has been approved.

## Verify before release

1. On iPhone Safari, create one synthetic booking with an independently verified SAR price. Select card; confirm a hosted PayTabs page on the provider domain and that only the Test Profile is used. Never use a real card.
2. Use the provider's approved test card to run success and rejection, verify the server callback even if Safari never returns, then test cancel and retry. Confirm an initiated payment cannot be launched twice and its verified paid status cannot revert.
3. Confirm the test payment reaches the existing LIS booking. Check latest status remains consistent on refresh and the patient is never charged for a changed booking snapshot without reviewing the new price.
4. Separately verify Apple Pay in a test-capable Apple account/device if offered. Test official refund/reconciliation and provider outages separately; a status simulation does not certify either.

Local tests fake the provider network and never create a real PayTabs session. They cover the actual handlers, callback verification and race guards, and the actual partial unique index on isolated PostgreSQL. No configuration in the hosted app or production database is changed by this branch.

Reference: [PayTabs test card guidance](https://support.paytabs.com/en/support/solutions/articles/60000712315-what-are-the-test-cards-available-to-perform-payments-) and [server-side callback behavior](https://support.paytabs.com/en/support/solutions/articles/60000805341).

## Domain rollout and rollback
The candidate now defaults to keeping new biocaredx.com browser checkout disabled in live mode while preserving the old GitHub Pages origin. The return/callback route and existing provider reconciliation are unchanged. After source acceptance for the original app, confirm merchant authorization for the actual domain and covered operator, an uncompromised credential, credentials/configuration for both edge functions, migration readiness, and no overlap with in-flight payments at key rotation. An existing test authorization does not authorize a real test charge. Set the server-side `PAYTABS_BIOCAREDX_LIVE_CHECKOUT=true` only after those gates; unset the switch to roll back only the new origin. No credentials belong in GitHub or this runbook. The Cloudflare test used an isolated test booking, not public patient-app checkout. It does not certify this launch.

### Dedicated storefront credential
For the canonical checkout use the separate `PAYTABS_BIOCAREDX_LIVE_SERVER_KEY` server-side, never the legacy credential or a client key. The PayTabs key is issued under the existing merchant profile and restricted to Sale and Query. Both handlers must deploy together: the creator uses a `BCW-` cart and the callback verifies that channel with the dedicated key. Disabling new web checkout does not stop reconciliation of existing web payments. The partial payment safety index was installed and verified unique and valid on the patient-booking production database on 2026-12-05; verify its definition rather than blindly re-running the DDL. Keep the rollout switch off until the browser and signed callback path are accepted; no real charge is authorized by testing.

### Hosted acceptance and release order
On 2026-12-05 the original booking endpoints in the isolated project created separate synthetic CBC orders at SAR 49. PayTabs Test authorized one and rejected the other; signed callbacks set paid and failed respectively. This is not a production charge or an iPhone acceptance. Deploy the callback and owner-scoped payment-status handler before the checkout creator; verify the legacy preflights and keep canonical creation off until the release gate is ready. The legacy return URL is unchanged.
