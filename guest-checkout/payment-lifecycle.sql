-- Guest booking payment lifecycle. Apply only to an isolated D1 first.
-- Guest contact and verified quote must be created by the first-party reservation transaction.
CREATE TABLE IF NOT EXISTS web_guest_payment (
 reference TEXT PRIMARY KEY,
 session_id TEXT NOT NULL,
 cart_id TEXT NOT NULL UNIQUE,
 total_halalas INTEGER NOT NULL CHECK(total_halalas BETWEEN 1 AND 2000000),
 branch TEXT NOT NULL,
 visit_day TEXT NOT NULL,
 period TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending_payment' CHECK(state IN ('pending_payment','creating','checkout_open','unconfirmed','paid','rejected')),
 provider_ref TEXT UNIQUE,
 payment_url TEXT,
 expires_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS web_guest_reception_outbox (
 reference TEXT PRIMARY KEY REFERENCES web_guest_payment(reference),
 branch TEXT NOT NULL,
 visit_day TEXT NOT NULL,
 period TEXT NOT NULL,
 total_halalas INTEGER NOT NULL,
 provider_ref TEXT NOT NULL UNIQUE,
 created_at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS web_guest_paid_outbox
AFTER UPDATE OF state ON web_guest_payment
WHEN NEW.state='paid' AND OLD.state<>'paid'
BEGIN
 INSERT INTO web_guest_reception_outbox(reference,branch,visit_day,period,total_halalas,provider_ref,created_at)
 VALUES(NEW.reference,NEW.branch,NEW.visit_day,NEW.period,NEW.total_halalas,NEW.provider_ref,NEW.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS web_guest_paid_immutable BEFORE UPDATE ON web_guest_payment
WHEN OLD.state='paid' AND (NEW.state<>OLD.state OR NEW.provider_ref IS NOT OLD.provider_ref OR NEW.total_halalas<>OLD.total_halalas OR NEW.cart_id<>OLD.cart_id)
BEGIN SELECT RAISE(ABORT,'paid transaction immutable'); END;
