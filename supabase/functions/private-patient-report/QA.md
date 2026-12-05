# Private patient report bridge

This reads the report from the **original LIS**. Signed clinical data stays in
the private LIS database; there is no public/bearer URL, Storage bucket,
client-side persistence, or copy of results in the patient database. This is
a separate retrieval path from approval notifications. It does not claim PDF
support or reuse old sharing links as evidence that a report was released.

Apply the approval migration and then the private-report binding migration in
an isolated synthetic Supabase project. The existing verified APP approval
registers the exact input booking/owner/report triple only after the canonical
patient order matches. Approvals without a patient identity cannot unlock a
report by themselves. Do not backfill by guessing; reconcile prior receipts
against authoritative source records and separate the legacy cohort.

Deploy `private-patient-report` with browser origins explicitly allowlisted via
`BIOCARE_REPORT_APP_ORIGINS`, the approved isolated full HTTPS endpoint
`BIOCARE_PRIVATE_LIS_REPORT_ENDPOINT` ending in
`/api/integration/patient-report`, and a **dedicated** matching server-owned key
`BIOCARE_PRIVATE_LIS_REPORT_KEY` / LIS `PATIENT_APP_REPORT_READ_KEY`. Never put it
in frontend JavaScript, the normal LIS sync key or build logs. Add no unverified
secret or production binding. Check connected Supabase Auth gateway behavior;
the Edge function always validates the patient bearer itself.

Each open verifies the session, exact booking owner and latest non-revoked
binding, then asks LIS afresh. LIS must enforce paid/completed/final status,
matching signed result snapshot and active/unexpired consent. Owner changes,
unresolved source mismatches, expired consent, and upstream failures are not
treated as delivery. The private response is not cached, has no shareable
URL, and the displayed view clears on closing, account change, or five
minutes. This does not recall a screenshot or data already viewed.

Known older `report_url` records follow their pre-existing display path while
the clinical owner reconciles them. No automatic legacy URL fallback on a failed
private retrieval. Set `window.BIOCARE_PRIVATE_RESULTS_ONLY=true` before the
cloud adapter is loaded only after legacy reports are migrated, and separately
audit/retire old backend share permissions and links; the UI setting alone
does not revoke them. No changes to legacy records are made here.

Before production: test the actual deployment from iPhone with one synthetic
owner and one distinct authorized patient; prove access denied while signed
out and to another account, then revoke/expire consent and ensure a refresh
returns no report. Verify the report team approves the displayed content.
