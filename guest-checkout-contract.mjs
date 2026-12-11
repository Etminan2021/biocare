// Curated guest catalog. The server must independently resolve prices and availability.
export const offers = Object.freeze([
  {
    "key": "package:P009",
    "ref": "P009",
    "name": "الباقة الأساسية",
    "type": "package"
  },
  {
    "key": "package:P011",
    "ref": "P011",
    "name": "الباقة الذهبية",
    "type": "package"
  },
  {
    "key": "package:P015",
    "ref": "P015",
    "name": "الباقة الماسية",
    "type": "package"
  },
  {
    "key": "package:P001",
    "ref": "P001",
    "name": "باقة وظائف الكبد",
    "type": "package"
  },
  {
    "key": "package:P002",
    "ref": "P002",
    "name": "باقة وظائف الكلى",
    "type": "package"
  },
  {
    "key": "test:CBC",
    "ref": "CBC",
    "name": "صورة الدم الكاملة",
    "type": "test"
  },
  {
    "key": "test:Vitamin D",
    "ref": "Vitamin D",
    "name": "فيتامين د",
    "type": "test"
  },
  {
    "key": "test:Vitamin B12",
    "ref": "Vitamin B12",
    "name": "فيتامين ب12",
    "type": "test"
  },
  {
    "key": "test:Ferritin",
    "ref": "Ferritin",
    "name": "مخزون الحديد",
    "type": "test"
  },
  {
    "key": "test:HbA1C",
    "ref": "HbA1C",
    "name": "السكر التراكمي",
    "type": "test"
  },
  {
    "key": "test:FBS",
    "ref": "FBS",
    "name": "السكر الصائم",
    "type": "test"
  },
  {
    "key": "test:TSH",
    "ref": "TSH",
    "name": "الهرمون المحفز للغدة الدرقية",
    "type": "test"
  },
  {
    "key": "test:Cholesterol Total",
    "ref": "Cholesterol Total",
    "name": "الكوليسترول الكلي",
    "type": "test"
  },
  {
    "key": "test:Cholesterol LDL",
    "ref": "Cholesterol LDL",
    "name": "الكوليسترول الضار",
    "type": "test"
  },
  {
    "key": "test:Triglycerides",
    "ref": "Triglycerides",
    "name": "الدهون الثلاثية",
    "type": "test"
  }
].map(Object.freeze));
const allowed = new Map(offers.map(offer => [offer.key, offer]));
export function verifyGuestSelection(keys) {
  if (!Array.isArray(keys) || !keys.length || keys.length > offers.length ||
      new Set(keys).size !== keys.length || keys.some(key => typeof key !== "string" || !allowed.has(key))) {
    throw new Error("INVALID_SELECTION");
  }
  return keys.map(key => allowed.get(key));
}
export function verifyQuote(expectedKeys, quote, now = Date.now()) {
  const keys = verifyGuestSelection(expectedKeys).map(x=>x.key);
  if (!quote || !/^[A-Za-z0-9_-]{24,128}$/.test(quote.id ?? "") ||
      quote.currency !== "SAR" || !Number.isSafeInteger(quote.totalHalalas) || quote.totalHalalas <= 0 ||
      !Number.isSafeInteger(quote.expiresAt) || quote.expiresAt <= now ||
      !Array.isArray(quote.itemKeys) || quote.itemKeys.length !== keys.length ||
      !keys.every(k=>quote.itemKeys.includes(k))) throw new Error("INVALID_QUOTE");
  return Object.freeze({id:quote.id,currency:"SAR",totalHalalas:quote.totalHalalas,expiresAt:quote.expiresAt});
}
export function securePaymentUrl(raw) {
  const u = new URL(raw);
  if (!["https://secure.paytabs.sa","https://secure.paytabs.com"].includes(u.origin) || u.username || u.password ||
      !/^\/payment\/page\/[A-Za-z0-9]+(?:\/[A-Za-z0-9]+)?\/?$/.test(u.pathname) || u.hash) {
    throw new Error("INVALID_PAYMENT_LINK");
  }
  return u.href;
}
