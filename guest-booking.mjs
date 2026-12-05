import { offers, verifyGuestSelection, verifyQuote } from "./guest-checkout-contract.mjs";

const form = document.getElementById("guest-form");
const status = document.getElementById("guest-status");
const review = document.getElementById("guest-review");
const quoteBox = document.getElementById("guest-quote");
const total = document.getElementById("guest-total");
const proceed = document.getElementById("guest-continue");
let generation = 0;
let ready = false;
const branch = document.getElementById("guest-branch");
const day = document.getElementById("guest-day");
const period = document.getElementById("guest-period");
const getVisit = () => ({branch:branch.value,day:day.value,period:period.value});
const visitReady = () => ready && branch.validity.valid && day.validity.valid && period.validity.valid &&
  branch.value && day.value && period.value;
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
  review.disabled = !visitReady() || current().length === 0;
  quoteBox.hidden = true;
  proceed.disabled = true;
}
form.addEventListener("change", () => {
  const friday = day.value && new Date(day.value + "T12:00:00Z").getUTCDay() === 5;
  for (const option of period.options) option.disabled = !!friday && option.dataset.friday === "no";
  if (period.selectedOptions[0]?.disabled) period.value = "";
  resetQuote();
});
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
  const openBranches = result?.branches;
  ready = ready && Array.isArray(openBranches) && openBranches.length > 0 &&
    /^\d{4}-\d{2}-\d{2}$/.test(result?.minDate ?? "") && /^\d{4}-\d{2}-\d{2}$/.test(result?.maxDate ?? "");
  if (ready) {
    const accepted = openBranches.filter(x => typeof x?.key === "string" &&
      /^[a-z0-9-]{2,50}$/.test(x.key) && typeof x.name === "string" && x.name.length < 120);
    ready = accepted.length > 0;
    accepted.forEach(x=>branch.append(new Option(x.name,x.key)));
    day.min=result.minDate; day.max=result.maxDate;
    branch.disabled=day.disabled=period.disabled=!ready;
    if (ready) status.textContent = "اختر الخدمة والزيارة المفضلة لعرض المبلغ.";
  }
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
    const quote = verifyQuote(keys, await api("/quote", {itemKeys: keys, ...getVisit()}));
    if (requestGeneration !== generation) return;
    total.textContent = new Intl.NumberFormat("ar-SA", {style:"currency",currency:"SAR"}).format(quote.totalHalalas / 100);
    quoteBox.hidden = false;
    status.textContent = "عُرض السعر. إتمام الحجز والدفع غير مفعّل في هذه المسودة.";
  } catch {
    if (requestGeneration === generation) status.textContent = "ما قدرنا نتحقق من المبلغ. لم يبدأ أي دفع.";
  } finally {
    if (requestGeneration === generation) review.disabled = !visitReady() || current().length === 0;
  }
});
