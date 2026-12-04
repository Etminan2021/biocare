# BioCare laboratory integration protocol v2

This source is a staging candidate. It is not evidence that the deployed patient
app or LIS uses v2. Validate the effective LIS route and gateway on a synthetic,
separate Supabase project; do not point QA at the patient database. No provider
transaction, clinical report or notification was sent by the local tests.

- Keep the function gateway configuration compatible with trusted server-to-server
  requests. Configure `LIS_BRIDGE_KEY_SHA256` securely from the assigned
  integration credential; do not put the digest or the credential in source.
  Missing or malformed configuration fails closed.
- GET with no cursor returns the first page. The function reads one extra row
  to know if another page exists. Use `schemaVersion: 2` and follow the
  opaque `nextCursor` only on the next request to the same endpoint.
  A null cursor signals completion even when the page contains 200 orders.
- Paging sorts by the immutable care order ID. Changes to recent timestamps
  won't reorder the scan; an order created concurrently below a cursor can
  be picked up on the next pull, which starts at page one. Monitor the
  consumer's page-budget error. This is not a change feed or a design for
  unbounded historical volume; move to a retained event outbox/incremental
  checkpoint before the scan size exceeds the operating budget.
- Run `node --test tests/lis-bridge-pagination.test.cjs` with Node 24.
  After rollout to the isolated environment, exercise >200 orders, replay,
  progression to review, a late payment, result approval, and one retry
  during an outbound failure; confirm no order is missing and no approved
  status is regressed. The outbound POST semantics remain unchanged here.
