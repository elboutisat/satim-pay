// Mock QR payment-intent lifecycle (v0.2 foundation slice).
// Mock data only — no real payments, not affiliated with SATIM.
// Production QR clearing/settlement happens via Switch Mobile / SATIM / GIE Monétique
// and certified issuer/acquirer rails, never in this prototype.
// Never accept or store full PAN, CVV/CVV2, PIN, OTP, or banking passwords.

import { createHash, randomUUID } from "node:crypto";

export const DEFAULT_QR_INTENT_TTL_SECONDS = 300;
export const MIN_QR_INTENT_TTL_SECONDS = 10;
export const MAX_QR_INTENT_TTL_SECONDS = 3600;
export const MAX_MOCK_AMOUNT_DZD = 100_000_000;

export const QR_INTENT_TRANSITIONS = Object.freeze({
  created: Object.freeze(["awaiting_user_auth", "cancelled", "expired"]),
  awaiting_user_auth: Object.freeze(["authorized", "declined", "cancelled", "expired"]),
  authorized: Object.freeze(["captured", "voided"]),
  captured: Object.freeze(["settled", "refunded"]),
  declined: Object.freeze([]),
  cancelled: Object.freeze([]),
  expired: Object.freeze([]),
  voided: Object.freeze([]),
  refunded: Object.freeze([]),
  settled: Object.freeze([]),
});

export const QR_INTENT_STATUSES = Object.freeze(Object.keys(QR_INTENT_TRANSITIONS));
export const QR_EXPIRABLE_STATUSES = Object.freeze(["created", "awaiting_user_auth"]);
export const QR_TERMINAL_STATUSES = Object.freeze(
  QR_INTENT_STATUSES.filter((status) => QR_INTENT_TRANSITIONS[status].length === 0),
);

const SAFE_SOURCE_REF_RE = /^(tok|acc)_[A-Za-z0-9_-]{3,64}$/;
const SAFE_MERCHANT_ID_RE = /^[A-Za-z0-9._-]{3,64}$/;
const SAFE_IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const RAW_PAN_CANDIDATE_RE = /^\d{12,19}$/;
const FORBIDDEN_KEYS = new Set([
  "pan",
  "cardnumber",
  "card_number",
  "cvv",
  "cvv2",
  "cvc",
  "pin",
  "pinblock",
  "pin_block",
  "otp",
  "password",
  "bankpassword",
  "bank_password",
]);

export class QrPaymentError extends Error {
  constructor(code, message, httpStatus = 400, details = null) {
    super(message);
    this.name = "QrPaymentError";
    this.code = code;
    this.httpStatus = httpStatus;
    if (details) this.details = details;
  }
}

function toTimestampMs(now) {
  if (now === undefined || now === null) return Date.now();
  const ms = now instanceof Date ? now.getTime() : typeof now === "string" ? Date.parse(now) : now;
  if (typeof ms !== "number" || !Number.isFinite(ms)) {
    throw new QrPaymentError("INVALID_TIMESTAMP", "طابع زمني غير صالح", 400);
  }
  return ms;
}

function normalizeKey(key) {
  return String(key).trim().toLowerCase().replace(/[\s-]/g, "");
}

/** Rejects payloads containing forbidden sensitive card or banking fields. */
export function assertNoSensitiveCardData(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) assertNoSensitiveCardData(item, depth + 1);
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    const normalized = normalizeKey(key);
    if (FORBIDDEN_KEYS.has(normalized) || FORBIDDEN_KEYS.has(key.toLowerCase())) {
      throw new QrPaymentError(
        "FORBIDDEN_SENSITIVE_DATA",
        "ممنوع إرسال أو تخزين PAN كامل أو CVV أو PIN أو كلمات سر في هذا النموذج",
        400,
      );
    }
    assertNoSensitiveCardData(entry, depth + 1);
  }
}

export function validateIdempotencyKey(key, { required = true } = {}) {
  if (key === undefined || key === null || key === "") {
    if (!required) return null;
    throw new QrPaymentError("IDEMPOTENCY_KEY_REQUIRED", "مفتاح التكرار Idempotency-Key مطلوب", 400);
  }
  if (typeof key !== "string" || !SAFE_IDEMPOTENCY_KEY_RE.test(key.trim())) {
    throw new QrPaymentError(
      "INVALID_IDEMPOTENCY_KEY",
      "مفتاح التكرار Idempotency-Key غير صالح (1-128 محرفاً آمناً بدون فراغات)",
      400,
    );
  }
  return key.trim();
}

function normalizeCreateInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new QrPaymentError("INVALID_PAYLOAD", "جسم الطلب يجب أن يكون كائناً صالحاً", 400);
  }
  assertNoSensitiveCardData(input);

  const {
    amountDzd,
    sourceRef,
    merchant = "تاجر تجريبي",
    merchantId = "mrc_mock_default",
    qrType = "dynamic",
    ttlSeconds = DEFAULT_QR_INTENT_TTL_SECONDS,
  } = input;

  if (typeof amountDzd !== "number" || !Number.isFinite(amountDzd) || amountDzd <= 0 || amountDzd > MAX_MOCK_AMOUNT_DZD) {
    throw new QrPaymentError("INVALID_AMOUNT", "مبلغ غير صالح بالدينار الجزائري (DZD)", 400);
  }
  if (Math.abs(amountDzd * 100 - Math.round(amountDzd * 100)) > 1e-9) {
    throw new QrPaymentError("INVALID_AMOUNT", "المبلغ يجب ألا يتجاوز رقمين بعد الفاصلة", 400);
  }

  if (typeof sourceRef !== "string" || !sourceRef.trim()) {
    throw new QrPaymentError("INVALID_SOURCE_REF", "مصدر الدفع مطلوب (توكن بطاقة tok_ أو حساب مرتبط acc_)", 400);
  }
  const cleanSourceRef = sourceRef.trim();
  const compactDigits = cleanSourceRef.replace(/[\s-]/g, "");
  if (RAW_PAN_CANDIDATE_RE.test(compactDigits)) {
    throw new QrPaymentError(
      "FORBIDDEN_SENSITIVE_DATA",
      "ممنوع استخدام رقم بطاقة كامل (PAN) كمصدر دفع — استخدم توكن tok_ أو حساب acc_",
      400,
    );
  }
  if (!SAFE_SOURCE_REF_RE.test(cleanSourceRef)) {
    throw new QrPaymentError("INVALID_SOURCE_REF", "صيغة مصدر الدفع غير صالحة (يجب أن يبدأ بـ tok_ أو acc_)", 400);
  }

  if (typeof merchant !== "string" || !merchant.trim() || merchant.trim().length > 120) {
    throw new QrPaymentError("INVALID_MERCHANT", "اسم التاجر غير صالح", 400);
  }
  if (typeof merchantId !== "string" || !SAFE_MERCHANT_ID_RE.test(merchantId.trim())) {
    throw new QrPaymentError("INVALID_MERCHANT_ID", "معرّف التاجر غير صالح", 400);
  }
  if (!["dynamic", "static"].includes(qrType)) {
    throw new QrPaymentError("INVALID_QR_TYPE", "نوع QR يجب أن يكون dynamic أو static", 400);
  }
  if (
    typeof ttlSeconds !== "number" ||
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds < MIN_QR_INTENT_TTL_SECONDS ||
    ttlSeconds > MAX_QR_INTENT_TTL_SECONDS
  ) {
    throw new QrPaymentError(
      "INVALID_TTL",
      `مهلة الصلاحية ttlSeconds يجب أن تكون عدداً صحيحاً بين ${MIN_QR_INTENT_TTL_SECONDS} و ${MAX_QR_INTENT_TTL_SECONDS} ثانية`,
      400,
    );
  }

  return {
    amountDzd: Math.round(amountDzd * 100) / 100,
    sourceRef: cleanSourceRef,
    merchant: merchant.trim(),
    merchantId: merchantId.trim(),
    qrType,
    ttlSeconds,
  };
}

function fingerprintCreateInput(normalized) {
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

function cloneIntent(intent) {
  return {
    ...intent,
    history: intent.history.map((entry) => ({ ...entry })),
  };
}

/** Creates a new mock QR payment intent with explicit expiry and audit history. */
export function createQrPaymentIntent(input, { idempotencyKey = null, now } = {}) {
  const normalized = normalizeCreateInput(input);
  const cleanKey = validateIdempotencyKey(idempotencyKey, { required: false });
  const nowMs = toTimestampMs(now);
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + normalized.ttlSeconds * 1000).toISOString();
  const id = `qri_${randomUUID().replace(/-/g, "").slice(0, 16)}`;

  return {
    id,
    method: "qr",
    qrType: normalized.qrType,
    qrPayload: `SATIMPAY:MOCK:QR:v0.2:${id}:${normalized.merchantId}:${normalized.amountDzd}:DZD`,
    amountDzd: normalized.amountDzd,
    currency: "DZD",
    sourceRef: normalized.sourceRef,
    merchant: normalized.merchant,
    merchantId: normalized.merchantId,
    status: "created",
    requiresUserAuth: true,
    ttlSeconds: normalized.ttlSeconds,
    createdAt,
    updatedAt: createdAt,
    expiresAt,
    idempotencyKey: cleanKey,
    mode: "mock",
    demo: true,
    history: [{ from: null, to: "created", at: createdAt }],
  };
}

/** Returns true when a QR payment intent is expired at the given timestamp. */
export function isQrIntentExpired(intent, now) {
  if (!intent || typeof intent !== "object") {
    throw new QrPaymentError("INVALID_INTENT", "نية الدفع غير صالحة", 400);
  }
  if (intent.status === "expired") return true;
  if (!QR_EXPIRABLE_STATUSES.includes(intent.status)) return false;
  const nowMs = toTimestampMs(now);
  const expiresMs = Date.parse(intent.expiresAt);
  if (!Number.isFinite(expiresMs)) return false;
  return nowMs >= expiresMs;
}

/** Lazily advances an expirable QR payment intent to "expired" once its TTL has elapsed. */
export function resolveQrIntentExpiry(intent, now) {
  if (!intent || typeof intent !== "object") {
    throw new QrPaymentError("INVALID_INTENT", "نية الدفع غير صالحة", 400);
  }
  if (intent.status === "expired" || !isQrIntentExpired(intent, now)) {
    return cloneIntent(intent);
  }
  const nowMs = toTimestampMs(now);
  const expiredAt = new Date(nowMs).toISOString();
  return {
    ...cloneIntent(intent),
    status: "expired",
    updatedAt: expiredAt,
    history: [
      ...intent.history.map((entry) => ({ ...entry })),
      { from: intent.status, to: "expired", at: expiredAt, reason: "ttl_elapsed" },
    ],
  };
}

/** Applies a safe, expiry-aware state transition to a QR payment intent. */
export function transitionQrPaymentIntent(intent, nextStatus, { now, reason, expectedStatus } = {}) {
  if (!intent || typeof intent !== "object" || !QR_INTENT_TRANSITIONS[intent.status]) {
    throw new QrPaymentError("INVALID_INTENT", "نية الدفع غير صالحة", 400);
  }
  if (typeof nextStatus !== "string" || !QR_INTENT_TRANSITIONS[nextStatus]) {
    throw new QrPaymentError("INVALID_STATUS", `حالة غير معروفة: ${String(nextStatus)}`, 400);
  }
  if (expectedStatus !== undefined && expectedStatus !== null) {
    if (typeof expectedStatus !== "string" || !QR_INTENT_TRANSITIONS[expectedStatus]) {
      throw new QrPaymentError("INVALID_STATUS", `الحالة المتوقعة غير معروفة: ${String(expectedStatus)}`, 400);
    }
    if (intent.status !== expectedStatus) {
      throw new QrPaymentError(
        "STATE_CONFLICT",
        `تعارض في الحالة المتوقعة: الحالي ${intent.status} والمتوقع ${expectedStatus}`,
        409,
      );
    }
  }
  if (reason !== undefined && reason !== null) {
    if (typeof reason !== "string" || reason.trim().length > 160) {
      throw new QrPaymentError("INVALID_REASON", "سبب الانتقال غير صالح", 400);
    }
  }

  const nowMs = toTimestampMs(now);
  const nowIso = new Date(nowMs).toISOString();
  const expired = isQrIntentExpired(intent, nowMs);

  if (intent.status === "expired") {
    throw new QrPaymentError("INTENT_EXPIRED", "انتهت صلاحية نية الدفع عبر QR ولا يمكن تعديلها", 409);
  }

  if (expired && nextStatus !== "expired") {
    throw new QrPaymentError("INTENT_EXPIRED", "انتهت صلاحية نية الدفع عبر QR ولا يمكن متابعة الانتقال", 409);
  }

  if (nextStatus === "expired" && !expired) {
    throw new QrPaymentError("NOT_EXPIRED_YET", "لم تنتهِ مهلة صلاحية نية الدفع بعد", 409);
  }

  const allowed = QR_INTENT_TRANSITIONS[intent.status];
  if (!allowed.includes(nextStatus)) {
    throw new QrPaymentError("INVALID_TRANSITION", `انتقال غير مسموح: ${intent.status} → ${nextStatus}`, 409);
  }

  const cleanReason = typeof reason === "string" && reason.trim() ? reason.trim() : undefined;
  const entry = {
    from: intent.status,
    to: nextStatus,
    at: nowIso,
    ...(cleanReason ? { reason: cleanReason } : nextStatus === "expired" ? { reason: "ttl_elapsed" } : {}),
  };

  return {
    ...cloneIntent(intent),
    status: nextStatus,
    updatedAt: nowIso,
    history: [...intent.history.map((item) => ({ ...item })), entry],
  };
}

/**
 * In-memory mock store for QR payment intents with idempotency key handling,
 * lazy/sweep expiry enforcement, and safe status transitions.
 */
export function createQrIntentStore({ clock = () => Date.now() } = {}) {
  const intents = new Map();
  const createIdempotency = new Map();
  const transitionIdempotency = new Map();

  function getNow(now) {
    return toTimestampMs(now === undefined ? clock() : now);
  }

  function syncExpiry(id, nowMs) {
    const stored = intents.get(id);
    if (!stored) return null;
    if (stored.status !== "expired" && isQrIntentExpired(stored, nowMs)) {
      const expiredIntent = resolveQrIntentExpiry(stored, nowMs);
      intents.set(id, expiredIntent);
      return expiredIntent;
    }
    return stored;
  }

  return {
    create(input, { idempotencyKey, now } = {}) {
      const cleanKey = validateIdempotencyKey(idempotencyKey, { required: true });
      const normalized = normalizeCreateInput(input);
      const requestHash = fingerprintCreateInput(normalized);
      const nowMs = getNow(now);

      const existingRecord = createIdempotency.get(cleanKey);
      if (existingRecord) {
        if (existingRecord.requestHash !== requestHash) {
          throw new QrPaymentError(
            "IDEMPOTENCY_CONFLICT",
            "مفتاح التكرار (Idempotency-Key) مستخدم سابقاً بمعطيات مختلفة",
            409,
          );
        }
        const resolved = syncExpiry(existingRecord.intentId, nowMs);
        return { intent: cloneIntent(resolved), idempotentReplay: true };
      }

      const intent = createQrPaymentIntent(normalized, { idempotencyKey: cleanKey, now: nowMs });
      intents.set(intent.id, intent);
      createIdempotency.set(cleanKey, {
        intentId: intent.id,
        requestHash,
        createdAt: intent.createdAt,
      });
      return { intent: cloneIntent(intent), idempotentReplay: false };
    },

    get(id, { now } = {}) {
      if (typeof id !== "string" || !id.trim()) return null;
      const resolved = syncExpiry(id.trim(), getNow(now));
      return resolved ? cloneIntent(resolved) : null;
    },

    list({ status, now } = {}) {
      if (status !== undefined && status !== null && status !== "") {
        if (!QR_INTENT_TRANSITIONS[status]) {
          throw new QrPaymentError("INVALID_STATUS", `حالة غير معروفة للتصفية: ${String(status)}`, 400);
        }
      }
      const nowMs = getNow(now);
      const items = [];
      for (const id of intents.keys()) {
        const resolved = syncExpiry(id, nowMs);
        if (!status || resolved.status === status) {
          items.push(cloneIntent(resolved));
        }
      }
      return items;
    },

    transition(id, nextStatus, { now, reason, expectedStatus, idempotencyKey = null } = {}) {
      const cleanId = typeof id === "string" ? id.trim() : "";
      const stored = intents.get(cleanId);
      if (!stored) {
        throw new QrPaymentError("INTENT_NOT_FOUND", "نية الدفع غير موجودة", 404);
      }

      const cleanKey = validateIdempotencyKey(idempotencyKey, { required: false });
      const nowMs = getNow(now);
      const transitionScopeKey = cleanKey ? `${cleanId}:${cleanKey}` : null;
      const transitionHash = cleanKey
        ? createHash("sha256")
            .update(
              JSON.stringify({
                nextStatus,
                reason: typeof reason === "string" ? reason.trim() : null,
                expectedStatus: expectedStatus ?? null,
              }),
            )
            .digest("hex")
        : null;

      if (transitionScopeKey) {
        const existingTransition = transitionIdempotency.get(transitionScopeKey);
        if (existingTransition) {
          if (existingTransition.requestHash !== transitionHash) {
            throw new QrPaymentError(
              "IDEMPOTENCY_CONFLICT",
              "مفتاح التكرار للانتقال مستخدم سابقاً بمعطيات مختلفة",
              409,
            );
          }
          const latest = syncExpiry(cleanId, nowMs);
          return { intent: cloneIntent(latest), idempotentReplay: true };
        }
      }

      // If TTL has elapsed for an expirable state, handle expiry deterministically.
      if (stored.status !== "expired" && isQrIntentExpired(stored, nowMs)) {
        if (nextStatus === "expired") {
          const expiredIntent = transitionQrPaymentIntent(stored, "expired", {
            now: nowMs,
            reason,
            expectedStatus,
          });
          intents.set(cleanId, expiredIntent);
          if (transitionScopeKey) {
            transitionIdempotency.set(transitionScopeKey, { requestHash: transitionHash });
          }
          return { intent: cloneIntent(expiredIntent), idempotentReplay: false };
        }
        if (typeof nextStatus !== "string" || !QR_INTENT_TRANSITIONS[nextStatus]) {
          throw new QrPaymentError("INVALID_STATUS", `حالة غير معروفة: ${String(nextStatus)}`, 400);
        }
        intents.set(cleanId, resolveQrIntentExpiry(stored, nowMs));
        throw new QrPaymentError("INTENT_EXPIRED", "انتهت صلاحية نية الدفع عبر QR ولا يمكن متابعة الانتقال", 409);
      }

      const updated = transitionQrPaymentIntent(stored, nextStatus, {
        now: nowMs,
        reason,
        expectedStatus,
      });
      intents.set(cleanId, updated);
      if (transitionScopeKey) {
        transitionIdempotency.set(transitionScopeKey, { requestHash: transitionHash });
      }
      return { intent: cloneIntent(updated), idempotentReplay: false };
    },

    expireStale({ now } = {}) {
      const nowMs = getNow(now);
      const expired = [];
      for (const [id, stored] of intents.entries()) {
        if (stored.status !== "expired" && isQrIntentExpired(stored, nowMs)) {
          const updated = resolveQrIntentExpiry(stored, nowMs);
          intents.set(id, updated);
          expired.push(cloneIntent(updated));
        }
      }
      return expired;
    },
  };
}
