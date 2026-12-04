import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const MAX_BODY_BYTES = 131_072;
type JsonRecord = Record<string, unknown>;

function jsonResponse(body: JsonRecord, status = 200): Response {
  return Response.json(body, { status });
}
function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : null;
}
function stringValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return v.length ? v : null;
}
function centsFrom(value: unknown): number | null {
  let amount: number;
  if (typeof value === "number") amount = value;
  else if (typeof value === "string" && /^\d+(?:\.\d{1,2})?$/.test(value.trim())) amount = Number(value);
  else return null;
  if (!Number.isFinite(amount) || amount < 0) return null;
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents) || Math.abs(amount * 100 - cents) > 1e-7) return null;
  return cents;
}
function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function verifyPayTabsSignature(rawBody: Uint8Array, suppliedSignature: string, serverKey: string): Promise<boolean> {
  if (!/^[A-Fa-f0-9]{64}$/.test(suppliedSignature)) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(serverKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, rawBody));
  const expected = bytesToHex(digest);
  const supplied = suppliedSignature.toLowerCase();
  let difference = 0;
  for (let i = 0; i < expected.length; i++) {
    difference |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  }
  return difference === 0;
}
function validPaymentTime(value: unknown): string {
  if (typeof value === "string") {
    const timestamp = Date.parse(value);
    if (Number.isFinite(timestamp)) return new Date(timestamp).toISOString();
  }
  return new Date().toISOString();
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return jsonResponse({ message: "Method not allowed", code: "METHOD_NOT_ALLOWED" }, 405);
  }

  const profileIdRaw = Deno.env.get("PAYTABS_PROFILE_ID")?.trim();
  let serverKey = Deno.env.get("PAYTABS_SERVER_KEY")?.split(String.fromCharCode(10)).join("").split(String.fromCharCode(13)).join("").trim();
  const baseUrlRaw = Deno.env.get("PAYTABS_BASE_URL")?.trim();
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!profileIdRaw || !baseUrlRaw || !supabaseUrl || !serviceRoleKey) {
    console.error("PayTabs callback configuration is incomplete");
    return jsonResponse({ message: "Server configuration error", code: "CONFIG_ERROR" }, 500);
  }

  const profileId = Number(profileIdRaw);
  if (!Number.isSafeInteger(profileId) || profileId <= 0) {
    return jsonResponse({ message: "Server configuration error", code: "CONFIG_ERROR" }, 500);
  }

  let queryEndpoint: URL;
  try {
    const baseUrl = new URL(baseUrlRaw);
    if (baseUrl.protocol !== "https:" || baseUrl.username || baseUrl.password) throw new Error("Invalid PayTabs URL");
    queryEndpoint = new URL("/payment/query", baseUrl.origin);
  } catch {
    return jsonResponse({ message: "Server configuration error", code: "CONFIG_ERROR" }, 500);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: vaultKey, error: vaultError } = await supabase.rpc("care_get_paytabs_server_key");
  if (!vaultError && vaultKey) {
    serverKey = String(vaultKey)
      .split(String.fromCharCode(10)).join("")
      .split(String.fromCharCode(13)).join("")
      .trim();
  }
  if (!serverKey) {
    return jsonResponse({ message: "Server configuration error", code: "CONFIG_ERROR" }, 500);
  }

  const signature = req.headers.get("signature");
  if (!signature) {
    return jsonResponse({ message: "Invalid callback signature", code: "INVALID_SIGNATURE" }, 401);
  }

  let callbackData: JsonRecord;
  try {
    const bodyBuffer = await req.arrayBuffer();
    if (bodyBuffer.byteLength === 0) {
      return jsonResponse({ message: "Empty callback", code: "EMPTY_CALLBACK" }, 400);
    }
    if (bodyBuffer.byteLength > MAX_BODY_BYTES) {
      return jsonResponse({ message: "Callback too large", code: "CALLBACK_TOO_LARGE" }, 413);
    }
    const rawBody = new Uint8Array(bodyBuffer);
    if (!(await verifyPayTabsSignature(rawBody, signature, serverKey))) {
      return jsonResponse({ message: "Invalid callback signature", code: "INVALID_SIGNATURE" }, 401);
    }
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody));
    const rec = asRecord(parsed);
    if (!rec) throw new Error("Invalid body");
    callbackData = rec;
  } catch {
    return jsonResponse({ message: "Invalid callback", code: "INVALID_CALLBACK" }, 400);
  }

  const tranRef = stringValue(callbackData.tran_ref);
  const cartId = stringValue(callbackData.cart_id);
  if (!tranRef || !cartId) {
    return jsonResponse({ message: "Missing transaction reference", code: "MISSING_TRANSACTION_REFERENCE" }, 400);
  }

  const { data: payment, error: paymentError } = await supabase
    .from("care_payments")
    .select("id, order_id, cart_id, tran_ref, amount, currency, status")
    .eq("cart_id", cartId)
    .maybeSingle();

  if (paymentError) {
    console.error("Payment lookup failed");
    return jsonResponse({ message: "Unable to verify payment", code: "PAYMENT_LOOKUP_FAILED" }, 500);
  }
  if (!payment) {
    return jsonResponse({ message: "Payment not found", code: "PAYMENT_NOT_FOUND" }, 404);
  }
  if (payment.tran_ref && String(payment.tran_ref) !== tranRef) {
    return jsonResponse({ message: "Transaction mismatch", code: "TRANSACTION_MISMATCH" }, 409);
  }

  let paytabsResponse: Response;
  try {
    paytabsResponse = await fetch(queryEndpoint, {
      method: "POST",
      headers: {
        Authorization: serverKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ profile_id: profileId, tran_ref: tranRef }),
    });
  } catch {
    return jsonResponse({ message: "Unable to verify transaction", code: "PAYTABS_QUERY_UNAVAILABLE" }, 502);
  }

  let queryData: JsonRecord;
  try {
    const rec = asRecord(await paytabsResponse.json());
    if (!rec) throw new Error("Invalid PayTabs response");
    queryData = rec;
  } catch {
    return jsonResponse({ message: "Unable to verify transaction", code: "INVALID_PAYTABS_RESPONSE" }, 502);
  }

  if (!paytabsResponse.ok) {
    return jsonResponse({ message: "Unable to verify transaction", code: "PAYTABS_QUERY_REJECTED" }, 502);
  }

  const verifiedTranRef = stringValue(queryData.tran_ref);
  const verifiedCartId = stringValue(queryData.cart_id);
  const verifiedCurrency = stringValue(queryData.cart_currency);
  const verifiedAmountCents = centsFrom(queryData.cart_amount);
  const storedAmountCents = centsFrom(payment.amount);

  if (
    verifiedTranRef !== tranRef ||
    verifiedCartId !== cartId ||
    verifiedCurrency?.toUpperCase() !== "SAR" ||
    String(payment.currency).toUpperCase() !== "SAR" ||
    verifiedAmountCents === null ||
    storedAmountCents === null ||
    verifiedAmountCents !== storedAmountCents
  ) {
    return jsonResponse({ message: "Transaction verification failed", code: "VERIFICATION_MISMATCH" }, 409);
  }

  const paymentResult = asRecord(queryData.payment_result);
  if (!paymentResult) {
    return jsonResponse({ message: "Transaction verification failed", code: "MISSING_PAYMENT_RESULT" }, 502);
  }

  const responseStatus = stringValue(paymentResult.response_status);
  const responseCode = stringValue(paymentResult.response_code);
  const responseMessage = stringValue(paymentResult.response_message);
  if (!responseStatus) {
    return jsonResponse({ message: "Transaction verification failed", code: "MISSING_RESPONSE_STATUS" }, 502);
  }

  const paymentInfo = asRecord(queryData.payment_info);
  const paymentMethod = paymentInfo
    ? stringValue(paymentInfo.payment_method) ?? stringValue(paymentInfo.card_scheme)
    : null;

  let nextStatus: "pending" | "paid" | "failed" | "cancelled";
  switch (responseStatus.toUpperCase()) {
    case "A": nextStatus = "paid"; break;
    case "H":
    case "P": nextStatus = "pending"; break;
    case "V": nextStatus = "cancelled"; break;
    case "D":
    case "E":
    case "X": nextStatus = "failed"; break;
    default: nextStatus = "pending";
  }

  if (payment.status === "paid") {
    return jsonResponse({ ok: true, status: "paid" });
  }

  const updateValues: JsonRecord = {
    status: nextStatus,
    tran_ref: tranRef,
    response_status: responseStatus,
    response_code: responseCode,
    response_message: responseMessage,
    payment_method: paymentMethod,
    updated_at: new Date().toISOString(),
  };
  if (nextStatus === "paid") {
    updateValues.paid_at = validPaymentTime(paymentResult.transaction_time);
  }

  const { data: updatedPayment, error: updateError } = await supabase
    .from("care_payments")
    .update(updateValues)
    .eq("id", payment.id)
    .neq("status", "paid")
    .select("status")
    .maybeSingle();

  if (updateError) {
    console.error("Payment status update failed");
    return jsonResponse({ message: "Unable to record payment status", code: "PAYMENT_UPDATE_FAILED" }, 500);
  }

  if (!updatedPayment) {
    // Another callback might have committed "paid" after the initial read.
    const { data: latest, error: latestError } = await supabase
      .from("care_payments").select("status").eq("id", payment.id).maybeSingle();
    if (latestError || latest?.status !== "paid") {
      return jsonResponse({ message: "Unable to confirm payment status", code: "PAYMENT_UPDATE_NOT_CONFIRMED" }, 500);
    }
    return jsonResponse({ ok: true, status: "paid" });
  }

  return jsonResponse({ ok: true, status: updatedPayment.status });
});
