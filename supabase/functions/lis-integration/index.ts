import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const PAGE_SIZE = 200;
const ORDER_CURSOR = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEY_HASH = /^[0-9a-f]{64}$/;
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function adminKey() {
  const serviceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (serviceRole) return serviceRole;
  const modern = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (modern) {
    try {
      const parsed = JSON.parse(modern);
      if (parsed?.default) return parsed.default as string;
    } catch (_) {}
  }
  return "";
}

function toLisStatus(value: string) {
  const map: Record<string, string> = {
    received: "requested",
    confirmed: "registered",
    assigned: "registered",
    en_route: "registered",
    arrived: "registered",
    sample_collected: "collected",
    processing: "processing",
    review: "review",
    ready: "completed",
    completed: "completed",
    cancelled: "cancelled",
  };
  return map[value] || "requested";
}

function toAppStatus(value: string) {
  const normalized = String(value || "").toLowerCase();
  if (["cancelled", "canceled", "rejected"].includes(normalized)) return "cancelled";
  if (["completed", "released", "approved", "final"].includes(normalized)) return "completed";
  if (["review", "reviewed", "validated", "pending_review"].includes(normalized)) return "review";
  if (["processing", "in_progress", "analyzing"].includes(normalized)) return "processing";
  if (["collected", "sample_collected"].includes(normalized)) return "sample_collected";
  return "confirmed";
}

function first<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });

  const expectedKeyHash = (Deno.env.get("LIS_BRIDGE_KEY_SHA256") || "").trim().toLowerCase();
  if (!KEY_HASH.test(expectedKeyHash)) return json({ error: "bridge_not_configured" }, 503);
  const suppliedKey = req.headers.get("x-biocare-integration-key") || "";
  const suppliedHash = await sha256Hex(suppliedKey);
  if (!suppliedKey || !constantTimeEqual(suppliedHash, expectedKeyHash)) {
    return json({ error: "unauthorized" }, 401);
  }

  const url = Deno.env.get("SUPABASE_URL") || "";
  const key = adminKey();
  if (!url || !key) return json({ error: "bridge_not_configured" }, 503);
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  try {
    if (req.method === "GET") {
      const params = new URL(req.url).searchParams;
      const cursors = params.getAll("cursor");
      const cursor = cursors[0] || "";
      if (cursors.length > 1 || (cursors.length === 1 && !ORDER_CURSOR.test(cursor))) {
        return json({ error: "invalid_cursor" }, 400);
      }
      let orderQuery = db.from("care_orders")
        .select("id,patient_id,order_number,service_type,service_name,status,created_at,updated_at,care_lab_booking_details(branch_key,requested_date,preferred_period,phone,customer_type,total_snapshot,pricing_complete),care_lab_booking_items(item_type,item_ref,item_name,price_snapshot),care_payments(status,amount,currency,paid_at)")
        .eq("service_type", "lab")
        .order("id", { ascending: true })
        .limit(PAGE_SIZE + 1);
      if (cursor) orderQuery = orderQuery.gt("id", cursor);
      const { data, error } = await orderQuery;
      if (error) throw error;
      const orders = (data || []).slice(0, PAGE_SIZE);
      const nextCursor = (data || []).length > PAGE_SIZE ? orders[orders.length - 1].id : null;

      const patientIds = [...new Set((orders || []).map((o: any) => o.patient_id).filter(Boolean))];
      const profileMap = new Map<string, any>();
      if (patientIds.length) {
        const { data: profiles, error: profileError } = await db
          .from("profiles")
          .select("id,full_name,phone")
          .in("id", patientIds);
        if (profileError) throw profileError;
        for (const profile of profiles || []) profileMap.set(profile.id, profile);
      }

      const events = (orders || []).map((order: any) => {
        const details: any = first(order.care_lab_booking_details);
        const profile = profileMap.get(order.patient_id) || {};
        const payments = Array.isArray(order.care_payments) ? order.care_payments : [];
        const paid = payments.find((p: any) => p.status === "paid" || p.paid_at);
        return {
          eventId: `patient-app:${order.id}:${order.updated_at}`,
          type: order.created_at === order.updated_at ? "booking.created" : "booking.updated",
          source: "patient_app",
          occurredAt: order.updated_at,
          patient: {
            id: order.patient_id,
            name: profile.full_name || "مريض بيوكير",
            phone: details?.phone || profile.phone || "",
          },
          order: {
            id: order.order_number,
            externalId: order.id,
            status: toLisStatus(order.status),
            branch: details?.branch_key || "",
            date: details?.requested_date || null,
            time: details?.preferred_period || null,
            paymentStatus: paid ? "paid" : "pending",
            total: details?.total_snapshot ?? null,
            items: (order.care_lab_booking_items || []).map((item: any) => ({
              type: item.item_type,
              id: item.item_ref,
              code: item.item_ref,
              name: item.item_name,
              price: item.price_snapshot,
            })),
          },
        };
      });
      return json({ schemaVersion: 2, events, count: events.length, nextCursor });
    }

    if (req.method === "POST") {
      const body = await req.json().catch(() => null);
      const bookingId = String(body?.bookingId || body?.orderId || "").trim();
      if (!bookingId) return json({ error: "booking_id_required" }, 400);

      let query = db.from("care_orders").select("id,patient_id,order_number,status").limit(1);
      query = /^[0-9a-f-]{36}$/i.test(bookingId) ? query.eq("id", bookingId) : query.eq("order_number", bookingId);
      const { data: found, error: findError } = await query.maybeSingle();
      if (findError) throw findError;
      if (!found) return json({ error: "booking_not_found" }, 404);

      const appStatus = toAppStatus(body?.status);
      const { error: updateError } = await db
        .from("care_orders")
        .update({ status: appStatus, updated_at: new Date().toISOString() })
        .eq("id", found.id);
      if (updateError) throw updateError;

      await db.from("care_order_events").insert({
        order_id: found.id,
        status: appStatus,
        actor_id: null,
      });

      const report = body?.report ?? null;
      if (report) {
        const reportUrl = typeof report === "string"
          ? report
          : (report.url || report.secureUrl || report.reportUrl || report.shareUrl || null);
        const { error: reportError } = await db.from("care_result_reports").upsert({
          order_id: found.id,
          report_url: reportUrl,
          report_payload: typeof report === "object" ? report : { url: reportUrl },
          status: "published",
          published_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }, { onConflict: "order_id" });
        if (reportError) throw reportError;
      }

      const notificationBody = report
        ? `نتيجتك للطلب ${found.order_number} أصبحت جاهزة.`
        : `تم تحديث حالة طلبك ${found.order_number}.`;
      const { error: notificationError } = await db.from("care_notifications").insert({
        patient_id: found.patient_id,
        title: report ? "نتيجتك جاهزة" : "تحديث حالة الطلب",
        body: notificationBody,
      });
      if (notificationError) throw notificationError;

      return json({ ok: true, bookingId: found.order_number, status: appStatus });
    }

    return json({ error: "method_not_allowed" }, 405);
  } catch (error) {
    console.error("lis-integration", error);
    return json({ error: "bridge_failed" }, 500);
  }
});

