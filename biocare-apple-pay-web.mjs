// Candidate only: intentionally not imported by the public booking page.
export function createBiocareApplePayWeb({ ApplePaySession, validateMerchant, authorize } = {}) {
  let busy = false;
  const usedQuotes = new Set();
  // The trusted backend supplies a short-lived owner-bound quote before the click.
  const available = () => {
    try {
      return typeof validateMerchant === "function" && typeof authorize === "function" &&
        ApplePaySession?.supportsVersion(3) === true && ApplePaySession?.canMakePayments() === true;
    } catch { return false; }
  };

  function start(quote) {
    if (!available() || busy || !quote || quote.currency !== "SAR" ||
        typeof quote.id !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(quote.id) ||
        !Number.isSafeInteger(quote.amountHalalas) || quote.amountHalalas <= 0 ||
        !Number.isSafeInteger(quote.expiresAt) || quote.expiresAt <= Date.now() || usedQuotes.has(quote.id)) {
      return Promise.resolve("unavailable");
    }
    const quoteId = quote.id;
    const amount = (quote.amountHalalas / 100).toFixed(2);
    busy = true;
    // Do not await anything before constructing/beginning the Apple session.
    return new Promise(resolve => {
      let session, finished = false, validating = false, validated = false, submitting = false;
      const finish = result => {
        if (finished) return;
        finished = true;
        busy = false;
        resolve(result);
      };
      const abort = () => {
        finish("unavailable");
        try { session?.abort(); } catch { /* no payment was submitted */ }
      };
      const complete = result => {
        if (finished) return;
        finish(result);
        try {
          session.completePayment({ status: result === "paid"
            ? ApplePaySession.STATUS_SUCCESS : ApplePaySession.STATUS_FAILURE });
        } catch { /* server remains the source of truth */ }
      };
      try {
        session = new ApplePaySession(3, {
          countryCode: "SA",
          currencyCode: "SAR",
          merchantCapabilities: ["supports3DS"],
          supportedNetworks: ["mada", "visa", "masterCard"],
          total: { label: "مختبرات بيوكير الطبية", type: "final", amount },
        });
        session.onvalidatemerchant = async () => {
          if (finished || validating) return;
          validating = true;
          try {
            // The backend uses its configured Apple gateway, not any URL from this event.
            const merchantSession = await validateMerchant({ quoteId });
            if (finished) return;
            if (!merchantSession || typeof merchantSession !== "object" || Array.isArray(merchantSession)) return abort();
            validated = true;
            session.completeMerchantValidation(merchantSession);
          } catch { if (!finished) abort(); }
        };
        session.onpaymentauthorized = async event => {
          if (finished || submitting) return;
          const token = event?.payment?.token;
          if (!validated || !token || typeof token !== "object" || !token.paymentData) return complete("unavailable");
          submitting = true;
          usedQuotes.add(quoteId);
          try {
            const result = await authorize({ quoteId, token });
            complete(result?.status === "paid" ? "paid" :
              result?.status === "declined" ? "declined" : "unconfirmed");
          } catch { complete("unconfirmed"); }
        };
        session.oncancel = () => {
          // Once sent, a cancellation must not offer an automatic second charge.
          if (!submitting) finish("cancelled");
        };
        session.begin();
      } catch { abort(); }
    });
  }
  return { available, start };
}
