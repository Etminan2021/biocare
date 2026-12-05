import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

import { readPaytabsEnvironment } from "../_shared/paytabs-env.ts";

type JsonRecord = Record<string, unknown>;

function biocareThemeId(isBiocareWeb: boolean, profileId: unknown, rawValue: string | undefined): number | undefined {
  if (!isBiocareWeb || String(profileId) !== "115900") return undefined;
  const value = rawValue?.trim() ?? "";
  if (!/^[1-9]\d{0,9}$/.test(value)) return undefined;
  const id = Number(value);
  return id <= 2147483647 ? id : undefined;
}

const ACTIVE_PAYMENT_STATUSES = ["initiated", "pending", "paid"];

let catalogCache: { expires: number; url: string; data: JsonRecord } | null = null;

function corsHeaders(origin: string | null): HeadersInit {
  const config = readPaytabsEnvironment(n => Deno.env.get(n));
  if (origin && config?.allowedOrigins.includes(origin)) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Vary": "Origin",
    };
  }
  return {};
}
function respond(req: Request, body: JsonRecord, status = 200): Response {
  return Response.json(body, { status, headers: corsHeaders(req.headers.get("origin")) });
}
function asRecord(v: unknown): JsonRecord | null {
  return v && typeof v === "object" && !Array.isArray(v) ? v as JsonRecord : null;
}
function str(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s ? s : null;
}
function money(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100) / 100;
}
function itemKey(type: string, id: string) {
  return `${type}:${id}`;
}
async function loadCatalog(url: string): Promise<JsonRecord> {
  if (catalogCache?.url === url && catalogCache.expires > Date.now()) return catalogCache.data;
  const res = await fetch(url, { redirect: "error", headers: { Accept: "text/plain" } });
  if (!res.ok) throw new Error("CATALOG_FETCH_FAILED");
  const js = await res.text();
  const m = js.match(/const b64="([^"]+)"/);
  if (!m) throw new Error("CATALOG_FORMAT_INVALID");
  const bytes = Uint8Array.from(atob(m[1]), c => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const text = await new Response(stream).text();
  const parsed: unknown = JSON.parse(text);
  const rec = asRecord(parsed);
  if (!rec) throw new Error("CATALOG_JSON_INVALID");
  catalogCache = { url, expires: Date.now() + 5 * 60_000, data: rec };
  return rec;
}

Deno.serve(async (req: Request) => {
  const config = readPaytabsEnvironment(n => Deno.env.get(n));
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") {
    if (!config?.allowedOrigins.includes(origin ?? "")) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (req.method !== "POST") return respond(req, { message: "Method not allowed", code: "METHOD_NOT_ALLOWED" }, 405);
  if (origin && !config?.allowedOrigins.includes(origin ?? "")) return respond(req, { message: "Origin not allowed", code: "ORIGIN_NOT_ALLOWED" }, 403);

  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!config || !serviceRoleKey) {
    return respond(req, { message: "Server configuration error", code: "CONFIG_ERROR" }, 500);
  }
  const isBiocareWeb = !config.test && origin === "https://biocaredx.com";
  // Keep the new storefront credential separate from the previous integration.
  let serverKey = isBiocareWeb ? Deno.env.get("PAYTABS_BIOCAREDX_LIVE_SERVER_KEY")?.trim() : config.serverKey;

  const auth = req.headers.get("authorization") || "";
  const token = auth.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return respond(req, { message: "Authentication required", code: "AUTH_REQUIRED" }, 401);

  const admin = createClient(config.database, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  if (!config.test && !isBiocareWeb) {
    const { data: vaultKey, error: vaultError } = await admin.rpc("care_get_paytabs_server_key");
    if (!vaultError && vaultKey) serverKey = String(vaultKey).trim().replace(/[\r\n]/g, "");
  }
  if (!serverKey) {
    return respond(req, { message: "Server configuration error", code: "CONFIG_ERROR" }, 500);
  }

  const { data: authData, error: authError } = await admin.auth.getUser(token);
  const user = authData?.user;
  if (authError || !user) return respond(req, { message: "Invalid session", code: "INVALID_SESSION" }, 401);

  let body: JsonRecord;
  try {
    const parsed: unknown = await req.json();
    const rec = asRecord(parsed);
    if (!rec) throw new Error();
    body = rec;
  } catch {
    return respond(req, { message: "Invalid request", code: "INVALID_REQUEST" }, 400);
  }

  const orderNumber = str(body.order_number)?.toUpperCase();
  if (!orderNumber || !/^BIO-[A-F0-9]{12}$/.test(orderNumber)) {
    return respond(req, { message: "Invalid order number", code: "INVALID_ORDER_NUMBER" }, 400);
  }

  const requestedMode = str(body.payment_mode)?.toLowerCase() ?? "card";
  if (!["card", "applepay"].includes(requestedMode)) {
    return respond(req, { message: "Invalid payment mode", code: "INVALID_PAYMENT_MODE" }, 400);
  }
  const paymentMode = requestedMode as "card" | "applepay";

  const { data: order, error: orderError } = await admin
    .from("care_orders")
    .select("id, order_number, patient_id, service_type, service_name, status")
    .eq("order_number", orderNumber)
    .eq("patient_id", user.id)
    .maybeSingle();

  if (orderError) return respond(req, { message: "Unable to load order", code: "ORDER_LOOKUP_FAILED" }, 500);
  if (!order) return respond(req, { message: "Order not found", code: "ORDER_NOT_FOUND" }, 404);
  if (order.service_type !== "lab") return respond(req, { message: "Unsupported order", code: "UNSUPPORTED_ORDER" }, 400);
  if (["cancelled", "completed", "ready"].includes(String(order.status))) {
    return respond(req, { message: "Order is not payable", code: "ORDER_NOT_PAYABLE" }, 409);
  }

  const { data: existing, error: existingError } = await admin
    .from("care_payments")
    .select("id, status, tran_ref, amount, currency, created_at")
    .eq("order_id", order.id)
    .in("status", ACTIVE_PAYMENT_STATUSES)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existingError) return respond(req, { message: "Unable to check payment", code: "PAYMENT_LOOKUP_FAILED" }, 500);
  if (existing) {
    return respond(req, {
      message: existing.status === "paid" ? "Order already paid" : "Payment already in progress",
      code: existing.status === "paid" ? "ALREADY_PAID" : "PAYMENT_IN_PROGRESS",
      status: existing.status,
      tran_ref: existing.tran_ref ?? null,
      amount: existing.amount,
      currency: existing.currency,
    }, 409);
  }

  const [{ data: details, error: detailsError }, { data: items, error: itemsError }] = await Promise.all([
    admin.from("care_lab_booking_details").select("customer_type, pricing_complete, total_snapshot").eq("order_id", order.id).maybeSingle(),
    admin.from("care_lab_booking_items").select("item_type, item_ref, item_name").eq("order_id", order.id).order("id"),
  ]);

  if (detailsError || itemsError) return respond(req, { message: "Unable to load booking", code: "BOOKING_LOOKUP_FAILED" }, 500);
  if (!details || !items?.length) return respond(req, { message: "Booking is incomplete", code: "BOOKING_INCOMPLETE" }, 409);
  if (!["saudi", "resident"].includes(String(details.customer_type))) {
    return respond(req, { message: "Invalid customer type", code: "INVALID_CUSTOMER_TYPE" }, 409);
  }

  let catalog: JsonRecord;
  try {
    catalog = await loadCatalog(config.catalogUrl);
  } catch {
    return respond(req, { message: "Pricing catalog unavailable", code: "CATALOG_UNAVAILABLE" }, 503);
  }

  const tests = Array.isArray(catalog.tests) ? catalog.tests : [];
  const packages = Array.isArray(catalog.packages) ? catalog.packages : [];
  const base = new Map<string, JsonRecord>();
  for (const raw of tests) {
    const rec = asRecord(raw); const id = rec ? str(rec.code) : null;
    if (rec && id) base.set(itemKey("test", id), rec);
  }
  for (const raw of packages) {
    const rec = asRecord(raw); const id = rec ? str(rec.id) : null;
    if (rec && id) base.set(itemKey("package", id), rec);
  }

  const refs = [...new Set(items.map((x: any) => String(x.item_ref)))];
  const [{ data: customRows, error: customError }, { data: overrideRows, error: overrideError }] = await Promise.all([
    admin.from("care_catalog_custom").select("item_type,item_id,name,price,active").in("item_id", refs),
    admin.from("care_catalog_overrides").select("item_type,item_id,active,display_name,price_override").in("item_id", refs),
  ]);
  if (customError || overrideError) return respond(req, { message: "Pricing unavailable", code: "PRICING_LOOKUP_FAILED" }, 500);

  const custom = new Map<string, any>((customRows || []).map((r: any) => [itemKey(String(r.item_type), String(r.item_id)), r]));
  const overrides = new Map<string, any>((overrideRows || []).map((r: any) => [itemKey(String(r.item_type), String(r.item_id)), r]));

  let subtotal = 0;
  const pricedItems: Array<{name: string; price: number}> = [];
  for (const row of items as any[]) {
    const type = String(row.item_type);
    const id = String(row.item_ref);
    if (!["test", "package"].includes(type) || !id) {
      return respond(req, { message: "Invalid booking item", code: "INVALID_ITEM" }, 409);
    }
    const key = itemKey(type, id);
    const baseRow = base.get(key) || null;
    const customRow = custom.get(key) || null;
    const overrideRow = overrides.get(key) || null;

    if (!baseRow && !customRow) {
      return respond(req, { message: "Item is no longer available", code: "ITEM_NOT_FOUND", item_id: id }, 409);
    }
    if (customRow && customRow.active === false) {
      return respond(req, { message: "Item is inactive", code: "ITEM_INACTIVE", item_id: id }, 409);
    }
    if (overrideRow && overrideRow.active === false) {
      return respond(req, { message: "Item is inactive", code: "ITEM_INACTIVE", item_id: id }, 409);
    }

    let price = money(baseRow?.price);
    if (customRow && customRow.price != null) price = money(customRow.price);
    if (overrideRow && overrideRow.price_override != null) price = money(overrideRow.price_override);
    if (price == null) {
      return respond(req, { message: "Price requires confirmation", code: "PRICE_UNAVAILABLE", item_id: id }, 409);
    }

    const name = str(overrideRow?.display_name) || str(customRow?.name) || str(baseRow?.name) || String(row.item_name || id);
    subtotal = Math.round((subtotal + price) * 100) / 100;
    pricedItems.push({ name, price });
  }

  const vat = String(details.customer_type) === "resident" ? Math.round(subtotal * 0.15 * 100) / 100 : 0;
  const total = Math.round((subtotal + vat) * 100) / 100;
  if (total <= 0) return respond(req, { message: "Invalid payment amount", code: "INVALID_AMOUNT" }, 409);

  if (details.pricing_complete && money(details.total_snapshot) !== total) {
    return respond(req, { message: "Booking price changed; refresh the booking", code: "BOOKING_PRICE_CHANGED" }, 409);
  }

  const cartId = `${isBiocareWeb ? "BCW" : "BIO"}-${crypto.randomUUID().replaceAll("-", "").slice(0, 24).toUpperCase()}`;
  const { data: payment, error: insertError } = await admin
    .from("care_payments")
    .insert({
      order_id: order.id,
      provider: "paytabs",
      cart_id: cartId,
      amount: total,
      currency: "SAR",
      status: "initiated",
    })
    .select("id")
    .single();

  if (insertError?.code === "23505") {
    return respond(req, { message: "Payment already in progress", code: "PAYMENT_IN_PROGRESS" }, 409);
  }
  if (insertError || !payment) {
    return respond(req, { message: "Unable to initialize payment", code: "PAYMENT_INIT_FAILED" }, 500);
  }

  const description = `Biocare ${orderNumber} - ${pricedItems.length} item(s)`.slice(0, 120);

  const paytabsPayload: JsonRecord = {
    profile_id: config.profileId,
    tran_type: "sale",
    tran_class: "ecom",
    cart_id: cartId,
    cart_currency: "SAR",
    cart_amount: total,
    cart_description: description,
    paypage_lang: "ar",
    return: !config.test && !isBiocareWeb ? "https://etminan2021.github.io/biocare/?payment=return" : config.returnUrl,
    callback: isBiocareWeb ? config.callbackUrl + "?channel=biocare-web" : config.callbackUrl,
  };

  const themeId = biocareThemeId(isBiocareWeb, config.profileId, Deno.env.get("PAYTABS_BIOCAREDX_THEME_CONFIG_ID"));
  if (themeId !== undefined) paytabsPayload.config_id = themeId;

  if (paymentMode === "applepay") {
    paytabsPayload.payment_methods = ["applepay"];
  } else {
    paytabsPayload.payment_methods = ["creditcard", "mada"];
    paytabsPayload.framed = true;
    paytabsPayload.framed_return_top = true;
  }

  let providerResponse: Response;
  try {
    providerResponse = await fetch(config.createEndpoint, {
      redirect: "error",
      method: "POST",
      headers: {
        Authorization: serverKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(paytabsPayload),
    });
  } catch (error) {
    const errorName = error instanceof Error ? error.name : "Error";
    console.error("PayTabs fetch failed", { name: errorName });
    await admin.from("care_payments").update({
      response_message: "Provider connection failed",
      updated_at: new Date().toISOString(),
    }).eq("id", payment.id).neq("status", "paid");
    return respond(req, { message: "Payment provider unavailable; do not retry immediately", code: "PROVIDER_OUTCOME_UNKNOWN" }, 502);
  }

  let providerData: JsonRecord | null = null;
  try { providerData = asRecord(await providerResponse.json()); } catch {}

  if (!providerResponse.ok || !providerData) {
    const paymentResult = providerData ? asRecord(providerData.payment_result) : null;
    const providerCode =
      str(providerData?.code) ??
      str(providerData?.response_code) ??
      str(paymentResult?.response_code);
    const providerMessage =
      str(providerData?.message) ??
      str(providerData?.response_message) ??
      str(paymentResult?.response_message) ??
      ("HTTP " + providerResponse.status);

    await admin.from("care_payments").update({
      status: "failed",
      response_code: providerCode,
      response_message: providerMessage.slice(0, 500),
      updated_at: new Date().toISOString(),
    }).eq("id", payment.id).neq("status", "paid");

    console.error("PayTabs rejected request", {
      http_status: providerResponse.status,
      code: providerCode,
      message: providerMessage.slice(0, 200),
    });

    return respond(req, {
      message: "Unable to create payment",
      code: "PROVIDER_REJECTED",
    }, 502);
  }

  const redirectUrlRaw = str(providerData.redirect_url);
  const tranRef = str(providerData.tran_ref);
  let redirectUrl: URL;
  try {
    if (!redirectUrlRaw || !tranRef) throw new Error();
    redirectUrl = new URL(redirectUrlRaw);
    if (redirectUrl.protocol !== "https:" || redirectUrl.username || redirectUrl.password || redirectUrl.port || !["secure.paytabs.sa", "secure.paytabs.com"].includes(redirectUrl.hostname)) throw new Error();
  } catch {
    await admin.from("care_payments").update({
      status: "failed",
      tran_ref: tranRef,
      response_message: "Invalid provider redirect",
      updated_at: new Date().toISOString(),
    }).eq("id", payment.id).neq("status", "paid");
    return respond(req, { message: "Invalid payment provider response", code: "INVALID_PROVIDER_RESPONSE" }, 502);
  }

  const { data: updated, error: updateError } = await admin.from("care_payments").update({
    status: "pending",
    tran_ref: tranRef,
    response_status: str(asRecord(providerData.payment_result)?.response_status),
    response_code: str(asRecord(providerData.payment_result)?.response_code),
    response_message: str(asRecord(providerData.payment_result)?.response_message),
    updated_at: new Date().toISOString(),
  }).eq("id", payment.id).neq("status", "paid").select("id").maybeSingle();

  if (updateError) {
    return respond(req, { message: "Payment created but status could not be stored; contact support before retrying", code: "PAYMENT_STATE_SAVE_FAILED" }, 500);
  }

  if (!updated) {
    return respond(req, { message: "Order already paid", code: "ALREADY_PAID" }, 409);
  }

  return respond(req, {
    ok: true,
    order_number: orderNumber,
    amount: total,
    currency: "SAR",
    tran_ref: tranRef,
    payment_url: redirectUrl.toString(),
    payment_mode: paymentMode,
  });
});

