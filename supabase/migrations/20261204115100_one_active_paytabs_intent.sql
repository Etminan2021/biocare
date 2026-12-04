-- Prevent two concurrent hosted checkout requests for the same booking.
-- An existing conflicting history is intentionally a migration blocker.
CREATE UNIQUE INDEX care_payments_one_active_paytabs_per_order
  ON public.care_payments (order_id)
  WHERE provider = 'paytabs' AND status IN ('initiated', 'pending', 'paid');
