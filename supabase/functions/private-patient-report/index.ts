import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE_HEADERS = { "cache-control": "private, no-store, max-age=0", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", vary: "Origin" };
const response = (body: unknown, status: number, headers: Headers) => {
  const output = new Headers(headers);
  output.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { status, headers: output });
};
const validString = (v: unknown, max: number) =>
  typeof v === "string" && v.length <= max && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(v);
const id = (v: unknown) => typeof v === "string" && !!v && v === v.trim() && validString(v,128) && !/[\n\r\t]/.test(v);
const displayScalar = (v: unknown) => v == null || validString(v, 512) || (typeof v === "number" && Number.isFinite(v));
const bindEqual = (a: any, b: any) => a && b && a.report_id === b.report_id
  && a.source_booking_id === b.source_booking_id && a.source_patient_id === b.source_patient_id;

function safeReport(source: any, expected: any) {
  const r = source?.report;
  if (source?.ok !== true || source?.reportProtocol !== 1 || !r
    || r.id !== expected.report_id || r.orderId !== expected.source_booking_id
    || !validString(r.patientName, 256) || !validString(r.branch, 256) || (r.summary != null && !validString(r.summary, 8192))
    || !validString(r.issuedAt, 128) || !validString(r.reviewerSignedAt, 128) || !r.issuedAt || !r.reviewerSignedAt
    || !Array.isArray(r.markers) || r.markers.length > 1000) return null;
  const markers = [];
  for (const m of r.markers) {
    if (!m || !validString(m.code, 128) || !validString(m.name, 512)
      || !displayScalar(m.value) || !displayScalar(m.unit) || !displayScalar(m.low) || !displayScalar(m.high)
      || !displayScalar(m.flag) || !(m.explanation == null || validString(m.explanation, 4096))) return null;
    markers.push({ code: m.code, name: m.name, value: m.value ?? null, unit: m.unit ?? null,
      low: m.low ?? null, high: m.high ?? null, flag: m.flag ?? null, explanation: m.explanation ?? null });
  }
  // Allowlisted fields only. In particular, never expose source IDs, URLs or credentials.
  return { patientName: r.patientName, issuedAt: r.issuedAt, branch: r.branch,
    summary: r.summary ?? "", reviewerSignedAt: r.reviewerSignedAt, markers };
}

Deno.serve(async (req: Request) => {
  const headers = new Headers(BASE_HEADERS);
  const origin = req.headers.get("origin");
  const allowed = (Deno.env.get("BIOCARE_REPORT_APP_ORIGINS") || "").split(",").map(x => x.trim());
  if (!origin || !allowed.includes(origin)) return response({ error: "origin_denied" }, 403, headers);
  headers.set("access-control-allow-origin", origin);
  headers.set("access-control-allow-methods", "POST, OPTIONS");
  headers.set("access-control-allow-headers", "apikey, authorization, content-type, x-client-info");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return response({ error: "method_not_allowed" }, 405, headers);

  const match = /^Bearer ([A-Za-z0-9_.-]{1,4096})$/.exec(req.headers.get("authorization") || "");
  if (!match) return response({ error: "sign_in_required" }, 401, headers);
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const upstream = Deno.env.get("BIOCARE_PRIVATE_LIS_REPORT_ENDPOINT");
  const reportKey = Deno.env.get("BIOCARE_PRIVATE_LIS_REPORT_KEY");
  if (!url || !key || !upstream || !reportKey || reportKey.length < 32)
    return response({ error: "report_service_unavailable" }, 503, headers);
  try {
    const endpoint = new URL(upstream);
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
      || endpoint.pathname !== "/api/integration/patient-report") {
      return response({ error: "report_service_unavailable" }, 503, headers);
    }
    const db = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
    // Auth validates the patient bearer; neither body nor headers select a patient.
    const { data: auth, error: authError } = await db.auth.getUser(match[1]);
    if (authError || !auth?.user?.id || !UUID.test(auth.user.id))
      return response({ error: "sign_in_required" }, 401, headers);
    const body = await req.json().catch(() => null);
    const booking = body?.bookingId;
    if (!id(booking)) return response({ error: "invalid_request" }, 400, headers);
    const authorize = () => db.rpc("care_private_report_access_v1", {
      p_order_number: booking, p_user_id: auth.user.id,
    }).maybeSingle();
    const { data: binding, error } = await authorize();
    if (error) return response({ error: "report_service_unavailable" }, 503, headers);
    if (!binding || !id(binding.source_booking_id) || !id(binding.report_id) || binding.source_patient_id !== auth.user.id)
      return response({ error: "report_unavailable" }, 404, headers);
    const artifact = await fetch(endpoint, { method: "POST", redirect: "error", cache: "no-store",
      signal: AbortSignal.timeout(5000),
      headers: { "content-type": "application/json", "x-biocare-report-key": reportKey },
      body: JSON.stringify({ bookingId: binding.source_booking_id, patientId: binding.source_patient_id,
        reportId: binding.report_id }),
    });
    if (artifact.status === 404) return response({ error: "report_unavailable" }, 404, headers);
    if (!artifact.ok || !artifact.headers.get("content-type")?.includes("application/json"))
      return response({ error: "report_service_unavailable" }, 503, headers);
    const report = safeReport(await artifact.json(), binding);
    if (!report) return response({ error: "report_unavailable" }, 404, headers);
    // Recheck the app binding after LIS returns to mitigate revocation during the request.
    const { data: current, error: recheckError } = await authorize();
    if (recheckError) return response({ error: "report_service_unavailable" }, 503, headers);
    if (!bindEqual(current,binding)) return response({ error: "report_unavailable" }, 404, headers);
    return response({ ok: true, report }, 200, headers);
  } catch {
    return response({ error: "report_service_unavailable" }, 503, headers);
  }
});
