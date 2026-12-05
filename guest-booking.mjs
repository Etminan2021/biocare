import { offers, verifyGuestSelection, verifyQuote } from "./guest-checkout-contract.mjs";

const form = document.getElementById("guest-form");
const status = document.getElementById("guest-status");
const review = document.getElementById("guest-review");
const quoteBox = document.getElementById("guest-quote");
const total = document.getElementById("guest-total");
const proceed = document.getElementById("guest-continue");
let generation = 0;
let ready = false;
const current = () => Array.from(form.querySelectorAll('input[type="checkbox"]:checked'), el => el.value);
for (const offer of offers) {
  const label = document.createElement("label");
  label.className = "card";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.value = offer.key;
  label.append(input, " ", offer.name);
  form.querySelector('[data-offers="' + offer.type + '"]').append(label);
}
function resetQuote() {
  generation += 1;
  review.disabled = !ready || current().length === 0;
  quoteBox.hidden = true;
  proceed.disabled = true;
}
form.addEventListener("change", resetQuote);
const route = "/api/guest-checkout";
async function api(path, payload) {
  const response = await fetch(route + path, {
    method: payload ? "POST" : "GET",
    credentials: "same-origin", redirect: "error", cache: "no-store",
    headers: payload ? {"Content-Type": "application/json", Accept:"application/json"} : {Accept:"application/json"},
    body: payload ? JSON.stringify(payload) : undefined,
  });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) throw new Error("UNAVAILABLE");
  return response.json();
}
// Until a verified guest service exists this remains a dry, non-collecting preview.
api("/readiness").then(result => {
  ready = result?.contract === "biocare-guest-v1" && result?.quoting === true;
  if (ready) status.textContent = "اختر الخدمة لعرض المبلغ المحدث.";
  resetQuote();
}).catch(() => {});
form.addEventListener("submit", async event => {
  event.preventDefault();
  if (!ready || review.disabled) return;
  let keys;
  try { keys = verifyGuestSelection(current()).map(offer => offer.key); }
  catch { return; }
  const requestGeneration = ++generation;
  review.disabled = true;
  quoteBox.hidden = true;
  status.textContent = "جارٍ التحقق من السعر والتوفر…";
  try {
    const quote = verifyQuote(keys, await api("/quote", {itemKeys: keys}));
    if (requestGeneration !== generation) return;
    total.textContent = new Intl.NumberFormat("ar-SA", {style:"currency",currency:"SAR"}).format(quote.totalHalalas / 100);
    quoteBox.hidden = false;
    status.textContent = "عُرض السعر. إتمام الحجز والدفع غير مفعّل في هذه المسودة.";
  } catch {
    if (requestGeneration === generation) status.textContent = "ما قدرنا نتحقق من المبلغ. لم يبدأ أي دفع.";
  } finally {
    if (requestGeneration === generation) review.disabled = !ready || current().length === 0;
  }
});
