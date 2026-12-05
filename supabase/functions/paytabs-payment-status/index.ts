import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

type JsonRecord = Record<string, unknown>;
function allowStatusOrigin(origin: string | null): boolean {
  const database = Deno.env.get("SUPABASE_URL")?.replace(/\/$/, "");
  if (database === "https://jlibhpavbqfeegsehekm.supabase.co") {
    return origin === "https://biocaredx.com" || origin === "https://etminan2021.github.io";
  }
  return database === "https://qbxmiysakxdveseohinj.supabase.co" && Deno.env.get("PAYTABS_MODE") === "test"
    && origin === "https://biocare-lis-qa-acceptance.wild-butterfly-9d21.workers.dev";
}

function headers(origin: string | null): HeadersInit {
  if (origin && allowStatusOrigin(origin)) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Vary": "Origin",
    };
  }
  return {};
}
function respond(req: Request, body: JsonRecord, status = 200) {
  return Response.json(body, { status, headers: headers(req.headers.get("origin")) });
}
function asRecord(v: unknown): JsonRecord | null {
  return v && typeof v === "object" && !Array.isArray(v) ? v as JsonRecord : null;
}
function str(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s ? s : null;
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") {
    if (!allowStatusOrigin(origin)) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: headers(origin) });
  }
  if (req.method !== "POST") return respond(req, { message: "Method not allowed", code: "METHOD_NOT_ALLOWED" }, 405);
  if (origin && !allowStatusOrigin(origin)) return respond(req, { message: "Origin not allowed", code: "ORIGIN_NOT_ALLOWED" }, 403);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) return respond(req, { message: "Server configuration error", code: "CONFIG_ERROR" }, 500);

  const token = (req.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return respond(req, { message: "Authentication required", code: "AUTH_REQUIRED" }, 401);

  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: authData, error: authError } = await admin.auth.getUser(token);
  const user = authData?.user;
  if (authError || !user) return respond(req, { message: "Invalid session", code: "INVALID_SESSION" }, 401);

  let body: JsonRecord;
  try {
    const rec = asRecord(await req.json());
    if (!rec) throw new Error();
    body = rec;
  } catch {
    return respond(req, { message: "Invalid request", code: "INVALID_REQUEST" }, 400);
  }

  const orderNumber = str(body.order_number)?.toUpperCase();
  if (!orderNumber || !/^BIO-[A-F0-9]{12}$/.test(orderNumber)) {
    return respond(req, { message: "Invalid order number", code: "INVALID_ORDER_NUMBER" }, 400);
  }

  const { data: order, error: orderError } = await admin
    .from("care_orders")
    .select("id,order_number")
    .eq("order_number", orderNumber)
    .eq("patient_id", user.id)
    .maybeSingle();

  if (orderError) return respond(req, { message: "Unable to load order", code: "ORDER_LOOKUP_FAILED" }, 500);
  if (!order) return respond(req, { message: "Order not found", code: "ORDER_NOT_FOUND" }, 404);

  const { data: payment, error: paymentError } = await admin
    .from("care_payments")
    .select("status,tran_ref,amount,currency,response_message,paid_at,created_at")
    .eq("order_id", order.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (paymentError) return respond(req, { message: "Unable to load payment", code: "PAYMENT_LOOKUP_FAILED" }, 500);
  if (!payment) return respond(req, { ok: true, order_number: orderNumber, status: "not_started" });

  return respond(req, {
    ok: true,
    order_number: orderNumber,
    status: payment.status,
    amount: payment.amount,
    currency: payment.currency,
    tran_ref: payment.tran_ref,
    message: payment.response_message,
    paid_at: payment.paid_at,
  });
});