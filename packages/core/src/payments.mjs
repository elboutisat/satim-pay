// Payment intent state machine (mock). Real authorisation/clearing happens
// at the issuer/acquirer via SATIM/GIE rails — never in this codebase.

const TRANSITIONS = {
  created: ["awaiting_user_auth", "cancelled"],
  awaiting_user_auth: ["authorized", "declined", "cancelled"],
  authorized: ["captured", "voided"],
  captured: ["refunded", "settled"],
  declined: [], cancelled: [], voided: [], refunded: [], settled: [],
};

export function createPaymentIntent({ amountDzd, method, sourceRef, merchant = "تجريبي" }) {
  if (!Number.isFinite(amountDzd) || amountDzd <= 0) throw new Error("مبلغ غير صالح");
  if (!["nfc", "qr", "online", "transfer"].includes(method)) throw new Error("وسيلة دفع غير مدعومة");
  if (!sourceRef) throw new Error("مصدر الدفع مطلوب (توكن بطاقة أو حساب مرتبط)");
  return {
    id: `pay_${Date.now().toString(36)}`,
    amountDzd, currency: "DZD", method, sourceRef, merchant,
    status: "created", requiresUserAuth: method === "nfc" || amountDzd >= 5000,
  };
}

export function transition(intent, next) {
  const allowed = TRANSITIONS[intent.status] || [];
  if (!allowed.includes(next)) throw new Error(`انتقال غير مسموح: ${intent.status} → ${next}`);
  return { ...intent, status: next };
}

/** NFC session descriptor for the UI/simulator only — no EMV cryptogram. */
export function createNfcSession({ deviceTokenRef }) {
  if (!deviceTokenRef?.startsWith("tok_")) throw new Error("يلزم توكن جهاز صادر عن المُصدر");
  return {
    mode: "hce_simulator",
    deviceTokenRef,
    expiresInSeconds: 60,
    userAuth: "biometric_or_device_pin",
    note: "الإنتاج: DPAN + cryptogram من منظومة المُصدر/TSP المعتمدة EMV فقط",
  };
}
