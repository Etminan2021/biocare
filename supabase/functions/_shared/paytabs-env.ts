// Keep live and test merchant credentials, origins and callbacks separate.
const BIOCARE_PRODUCTION_DB = "https://jlibhpavbqfeegsehekm.supabase.co";
const BIOCARE_CANONICAL_PAYMENT_ORIGIN = "https://biocaredx.com";
const BIOCARE_LEGACY_PAYMENT_ORIGIN = "https://etminan2021.github.io";
const BIOCARE_PAYMENT_ORIGINS = [BIOCARE_CANONICAL_PAYMENT_ORIGIN, BIOCARE_LEGACY_PAYMENT_ORIGIN];
const PAYTABS_HOSTS = ["secure.paytabs.sa", "secure.paytabs.com"];
const PAYMENT_CATALOG = "https://raw.githubusercontent.com/Etminan2021/biocare/main/catalog.js";
type ReadPaymentEnv = (name: string) => string | undefined;

function paymentHttps(value: string | undefined): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) return null;
    return url;
  } catch { return null; }
}
export function readPaytabsEnvironment(get: ReadPaymentEnv) {
  const database = paymentHttps(get("SUPABASE_URL"));
  if (!database || !/^[a-z0-9]{20}\.supabase\.co$/.test(database.hostname) ||
      database.pathname !== "/" || database.search) return null;
  const configuredMode = get("PAYTABS_MODE")?.trim();
  const production = database.origin === BIOCARE_PRODUCTION_DB;
  const mode = configuredMode || (production ? "live" : "");
  if (mode !== (production ? "live" : "test")) return null;
  const test = mode === "test";
  const prefix = test ? "PAYTABS_TEST_" : "PAYTABS_";
  const profileRaw = get(prefix + "PROFILE_ID")?.trim() ?? "";
  const profileId = Number(profileRaw);
  const serverKey = get(prefix + "SERVER_KEY")?.trim().replace(/[\r\n]/g, "") || "";
  const provider = paymentHttps(get(prefix + "BASE_URL"));
  if (!/^\d+$/.test(profileRaw) || !Number.isSafeInteger(profileId) || profileId < 1 ||
      !provider || !PAYTABS_HOSTS.includes(provider.hostname) || provider.pathname !== "/" ||
      provider.search || (test && !serverKey)) return null;

  const returnTo = test ? paymentHttps(get("PAYTABS_TEST_APP_URL")) :
    paymentHttps("https://biocaredx.com/app.html");
  if (!returnTo || returnTo.search ||
      (test && BIOCARE_PAYMENT_ORIGINS.includes(returnTo.origin))) return null;
  const catalog = test ? paymentHttps(get("PAYTABS_TEST_CATALOG_URL")) : paymentHttps(PAYMENT_CATALOG);
  if (!catalog || (test && (catalog.origin !== "https://raw.githubusercontent.com" || catalog.search ||
      !/^\/Etminan2021\/biocare\/[a-f0-9]{40}\/catalog\.js$/.test(catalog.pathname)))) return null;
  returnTo.searchParams.set("payment", "return");
  return {
    test, profileId, serverKey, database: database.origin,
    allowedOrigins: test ? [returnTo.origin] :
      get("PAYTABS_BIOCAREDX_LIVE_CHECKOUT") === "true" ? BIOCARE_PAYMENT_ORIGINS : [BIOCARE_LEGACY_PAYMENT_ORIGIN],
    createEndpoint: new URL("/payment/request", provider.origin),
    queryEndpoint: new URL("/payment/query", provider.origin),
    callbackUrl: new URL("/functions/v1/paytabs-callback", database.origin).href,
    returnUrl: returnTo.href, catalogUrl: catalog.href,
  };
}
