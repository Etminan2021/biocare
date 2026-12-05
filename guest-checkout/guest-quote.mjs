import { verifyGuestSelection } from "../guest-checkout-contract.mjs";

export function buildGuestQuoteService({ catalog, store, newId, clock = Date.now }) {
  const sessionOk = session => typeof session === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(session);
  const fail = code => { throw new Error(code); };

  async function quote(session, payload) {
    if (!sessionOk(session)) fail("GUEST_SESSION_REQUIRED");
    if (!payload || typeof payload !== "object" ||
        Object.keys(payload).length !== 1 || !Object.hasOwn(payload, "itemKeys")) fail("INVALID_REQUEST");
    const items = verifyGuestSelection(payload.itemKeys);
    // This reader belongs to the server and must resolve active prices including VAT.
    const priced = await catalog.finalPrices(items);
    if (!(priced instanceof Map) || priced.size !== items.length) fail("UNAVAILABLE");
    const priceRows = items.map(item => {
      const price = priced.get(item.key);
      if (price?.active !== true || price?.currency !== "SAR" ||
          !Number.isSafeInteger(price.totalHalalas) || price.totalHalalas <= 0) fail("UNAVAILABLE");
      return { key: item.key, totalHalalas: price.totalHalalas };
    });
    const totalHalalas = priceRows.reduce((sum, item) => sum + item.totalHalalas, 0);
    if (!Number.isSafeInteger(totalHalalas)) fail("UNAVAILABLE");
    const id = newId();
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{24,128}$/.test(id)) fail("UNAVAILABLE");
    const expiresAt = clock() + 10 * 60 * 1000;
    // insertUnique must reject duplicates and never overwrite a quote.
    await store.insertUnique({ id, session, items: priceRows, totalHalalas, currency:"SAR", expiresAt });
    return { id, itemKeys: items.map(x=>x.key), currency:"SAR", totalHalalas, expiresAt };
  }

  async function byOwner(session, id) {
    if (!sessionOk(session) || typeof id !== "string" || !/^[A-Za-z0-9_-]{24,128}$/.test(id)) return null;
    const now = clock();
    const quote = await store.getOwnedActive({ id, session, now });
    if (!quote || quote.session !== session || quote.id !== id || quote.expiresAt <= now) return null;
    return quote;
  }
  return {quote, byOwner};
}
