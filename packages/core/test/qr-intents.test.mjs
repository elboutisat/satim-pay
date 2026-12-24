import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_QR_INTENT_TTL_SECONDS,
  QR_TERMINAL_STATUSES,
  QrPaymentError,
  createQrPaymentIntent,
  isQrIntentExpired,
  resolveQrIntentExpiry,
  transitionQrPaymentIntent,
  createQrIntentStore,
} from "../src/index.mjs";

const BASE_TIME = Date.parse("2026-12-24T12:00:00.000Z");

test("createQrPaymentIntent creates mock QR intent with defaults, TTL, and history", () => {
  const intent = createQrPaymentIntent(
    { amountDzd: 2450, sourceRef: "tok_mock_4242_visa", merchant: "سوبر ماركت الجزائر" },
    { idempotencyKey: "req-qr-001", now: BASE_TIME },
  );

  assert.match(intent.id, /^qri_[0-9a-f]{16}$/);
  assert.equal(intent.method, "qr");
  assert.equal(intent.qrType, "dynamic");
  assert.equal(intent.amountDzd, 2450);
  assert.equal(intent.currency, "DZD");
  assert.equal(intent.sourceRef, "tok_mock_4242_visa");
  assert.equal(intent.merchant, "سوبر ماركت الجزائر");
  assert.equal(intent.status, "created");
  assert.equal(intent.requiresUserAuth, true);
  assert.equal(intent.ttlSeconds, DEFAULT_QR_INTENT_TTL_SECONDS);
  assert.equal(intent.createdAt, "2026-12-24T12:00:00.000Z");
  assert.equal(intent.expiresAt, "2026-12-24T12:05:00.000Z");
  assert.equal(intent.idempotencyKey, "req-qr-001");
  assert.equal(intent.mode, "mock");
  assert.equal(intent.demo, true);
  assert.ok(intent.qrPayload.includes("SATIMPAY:MOCK:QR:v0.2:"));
  assert.deepEqual(intent.history, [{ from: null, to: "created", at: "2026-12-24T12:00:00.000Z" }]);

  // Back-to-back intents at the same timestamp must get unique IDs.
  const second = createQrPaymentIntent({ amountDzd: 500, sourceRef: "acc_demo_ccp" }, { now: BASE_TIME });
  assert.notEqual(intent.id, second.id);
});

test("createQrPaymentIntent rejects raw PAN, CVV, PIN, and invalid inputs", () => {
  assert.throws(
    () => createQrPaymentIntent({ amountDzd: 1000, sourceRef: "4242 4242 4242 4242" }),
    (err) => err instanceof QrPaymentError && err.code === "FORBIDDEN_SENSITIVE_DATA" && err.httpStatus === 400,
  );
  assert.throws(
    () => createQrPaymentIntent({ amountDzd: 1000, sourceRef: "tok_mock_4242_visa", pan: "4242424242424242" }),
    (err) => err instanceof QrPaymentError && err.code === "FORBIDDEN_SENSITIVE_DATA",
  );
  assert.throws(
    () => createQrPaymentIntent({ amountDzd: 1000, sourceRef: "tok_mock_4242_visa", cvv: "123" }),
    (err) => err instanceof QrPaymentError && err.code === "FORBIDDEN_SENSITIVE_DATA",
  );
  assert.throws(
    () => createQrPaymentIntent({ amountDzd: 1000, sourceRef: "tok_mock_4242_visa", meta: { pin: "0000" } }),
    (err) => err instanceof QrPaymentError && err.code === "FORBIDDEN_SENSITIVE_DATA",
  );
  assert.throws(
    () => createQrPaymentIntent({ amountDzd: 0, sourceRef: "tok_mock_4242_visa" }),
    (err) => err instanceof QrPaymentError && err.code === "INVALID_AMOUNT",
  );
  assert.throws(
    () => createQrPaymentIntent({ amountDzd: 10.125, sourceRef: "tok_mock_4242_visa" }),
    (err) => err instanceof QrPaymentError && err.code === "INVALID_AMOUNT",
  );
  assert.throws(
    () => createQrPaymentIntent({ amountDzd: 100, sourceRef: "invalid_ref" }),
    (err) => err instanceof QrPaymentError && err.code === "INVALID_SOURCE_REF",
  );
  assert.throws(
    () => createQrPaymentIntent({ amountDzd: 100, sourceRef: "tok_mock_4242_visa", ttlSeconds: 5 }),
    (err) => err instanceof QrPaymentError && err.code === "INVALID_TTL",
  );
});

test("safe status transitions follow the QR state machine and preserve immutability", () => {
  const created = createQrPaymentIntent(
    { amountDzd: 3200, sourceRef: "acc_demo_ccp", ttlSeconds: 120 },
    { now: BASE_TIME },
  );

  // Illegal direct jumps are blocked.
  assert.throws(
    () => transitionQrPaymentIntent(created, "authorized", { now: BASE_TIME + 1000 }),
    (err) => err instanceof QrPaymentError && err.code === "INVALID_TRANSITION" && err.httpStatus === 409,
  );
  assert.throws(
    () => transitionQrPaymentIntent(created, "settled", { now: BASE_TIME + 1000 }),
    (err) => err instanceof QrPaymentError && err.code === "INVALID_TRANSITION",
  );

  const awaiting = transitionQrPaymentIntent(created, "awaiting_user_auth", {
    now: BASE_TIME + 5_000,
    expectedStatus: "created",
    reason: "qr_scanned",
  });
  // Input intent was not mutated.
  assert.equal(created.status, "created");
  assert.equal(created.history.length, 1);
  assert.equal(awaiting.status, "awaiting_user_auth");
  assert.equal(awaiting.history.length, 2);

  // Optimistic concurrency guard catches stale expectedStatus.
  assert.throws(
    () => transitionQrPaymentIntent(awaiting, "authorized", { now: BASE_TIME + 10_000, expectedStatus: "created" }),
    (err) => err instanceof QrPaymentError && err.code === "STATE_CONFLICT" && err.httpStatus === 409,
  );

  const authorized = transitionQrPaymentIntent(awaiting, "authorized", { now: BASE_TIME + 15_000 });
  const captured = transitionQrPaymentIntent(authorized, "captured", { now: BASE_TIME + 20_000 });
  const settled = transitionQrPaymentIntent(captured, "settled", { now: BASE_TIME + 60_000 });

  assert.equal(settled.status, "settled");
  assert.equal(settled.history.length, 5);
  assert.deepEqual(
    settled.history.map((h) => h.to),
    ["created", "awaiting_user_auth", "authorized", "captured", "settled"],
  );

  // Terminal states refuse further transitions.
  for (const terminal of QR_TERMINAL_STATUSES) {
    const fakeTerminal = { ...settled, status: terminal };
    assert.throws(
      () => transitionQrPaymentIntent(fakeTerminal, "cancelled", { now: BASE_TIME + 65_000 }),
      (err) => err instanceof QrPaymentError && err.httpStatus === 409,
    );
  }
});

test("expiry rules block premature expiry, expire stale pre-auth intents, and spare authorized intents", () => {
  const intent = createQrPaymentIntent(
    { amountDzd: 1500, sourceRef: "tok_mock_4242_visa", ttlSeconds: 60 },
    { now: BASE_TIME },
  );

  // Before TTL elapses, intent is not expired and cannot be manually marked expired.
  assert.equal(isQrIntentExpired(intent, BASE_TIME + 59_999), false);
  assert.throws(
    () => transitionQrPaymentIntent(intent, "expired", { now: BASE_TIME + 30_000 }),
    (err) => err instanceof QrPaymentError && err.code === "NOT_EXPIRED_YET" && err.httpStatus === 409,
  );

  // At/after TTL, intent is expired and non-expiry transitions are rejected.
  assert.equal(isQrIntentExpired(intent, BASE_TIME + 60_000), true);
  assert.throws(
    () => transitionQrPaymentIntent(intent, "awaiting_user_auth", { now: BASE_TIME + 60_000 }),
    (err) => err instanceof QrPaymentError && err.code === "INTENT_EXPIRED" && err.httpStatus === 409,
  );

  const resolved = resolveQrIntentExpiry(intent, BASE_TIME + 65_000);
  assert.equal(resolved.status, "expired");
  assert.equal(resolved.history.at(-1).reason, "ttl_elapsed");

  // Once authorized before expiry, passing expiresAt does NOT expire the intent.
  const awaiting = transitionQrPaymentIntent(intent, "awaiting_user_auth", { now: BASE_TIME + 10_000 });
  const authorized = transitionQrPaymentIntent(awaiting, "authorized", { now: BASE_TIME + 20_000 });
  assert.equal(isQrIntentExpired(authorized, BASE_TIME + 600_000), false);
  const captured = transitionQrPaymentIntent(authorized, "captured", { now: BASE_TIME + 600_000 });
  assert.equal(captured.status, "captured");
});

test("createQrIntentStore enforces idempotency keys, payload conflicts, and expiry persistence", () => {
  let now = BASE_TIME;
  const store = createQrIntentStore({ clock: () => now });

  // Missing or invalid idempotency key is rejected.
  assert.throws(
    () => store.create({ amountDzd: 900, sourceRef: "tok_mock_4242_visa" }, {}),
    (err) => err instanceof QrPaymentError && err.code === "IDEMPOTENCY_KEY_REQUIRED",
  );
  assert.throws(
    () => store.create({ amountDzd: 900, sourceRef: "tok_mock_4242_visa" }, { idempotencyKey: "bad key with spaces" }),
    (err) => err instanceof QrPaymentError && err.code === "INVALID_IDEMPOTENCY_KEY",
  );

  // First creation succeeds.
  const first = store.create(
    { amountDzd: 900, sourceRef: "tok_mock_4242_visa", ttlSeconds: 60 },
    { idempotencyKey: "idem-001" },
  );
  assert.equal(first.idempotentReplay, false);

  // Exact replay returns the same intent without creating a duplicate.
  const replay = store.create(
    { amountDzd: 900, sourceRef: "tok_mock_4242_visa", ttlSeconds: 60 },
    { idempotencyKey: "idem-001" },
  );
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.intent.id, first.intent.id);
  assert.equal(store.list().length, 1);

  // Same key with different payload throws 409 conflict.
  assert.throws(
    () => store.create({ amountDzd: 950, sourceRef: "tok_mock_4242_visa", ttlSeconds: 60 }, { idempotencyKey: "idem-001" }),
    (err) => err instanceof QrPaymentError && err.code === "IDEMPOTENCY_CONFLICT" && err.httpStatus === 409,
  );

  // Transition idempotency works safely and rejects conflicting target status.
  const tr1 = store.transition(first.intent.id, "awaiting_user_auth", { idempotencyKey: "tr-1" });
  assert.equal(tr1.idempotentReplay, false);
  assert.equal(tr1.intent.status, "awaiting_user_auth");

  const tr1Replay = store.transition(first.intent.id, "awaiting_user_auth", { idempotencyKey: "tr-1" });
  assert.equal(tr1Replay.idempotentReplay, true);
  assert.equal(tr1Replay.intent.status, "awaiting_user_auth");

  assert.throws(
    () => store.transition(first.intent.id, "cancelled", { idempotencyKey: "tr-1" }),
    (err) => err instanceof QrPaymentError && err.code === "IDEMPOTENCY_CONFLICT" && err.httpStatus === 409,
  );

  // Advance clock past TTL; attempting to authorize rejects and persists expired state.
  now = BASE_TIME + 61_000;
  assert.throws(
    () => store.transition(first.intent.id, "authorized"),
    (err) => err instanceof QrPaymentError && err.code === "INTENT_EXPIRED" && err.httpStatus === 409,
  );
  const fetched = store.get(first.intent.id);
  assert.equal(fetched.status, "expired");

  // Replaying original create key now returns the expired state.
  const replayAfterExpiry = store.create(
    { amountDzd: 900, sourceRef: "tok_mock_4242_visa", ttlSeconds: 60 },
    { idempotencyKey: "idem-001" },
  );
  assert.equal(replayAfterExpiry.idempotentReplay, true);
  assert.equal(replayAfterExpiry.intent.status, "expired");
});

test("store.expireStale expires only elapsed pre-auth intents and returns defensive clones", () => {
  let now = BASE_TIME;
  const store = createQrIntentStore({ clock: () => now });

  const { intent: stale } = store.create(
    { amountDzd: 1200, sourceRef: "acc_demo_ccp", ttlSeconds: 30 },
    { idempotencyKey: "stale-1" },
  );
  const { intent: active } = store.create(
    { amountDzd: 2000, sourceRef: "acc_demo_ccp", ttlSeconds: 30 },
    { idempotencyKey: "active-1" },
  );
  store.transition(active.id, "awaiting_user_auth");
  store.transition(active.id, "authorized");

  // Mutating returned clone must not affect store state.
  stale.status = "settled";
  assert.equal(store.get(stale.id).status, "created");

  now = BASE_TIME + 35_000;
  const expired = store.expireStale();
  assert.equal(expired.length, 1);
  assert.equal(expired[0].id, stale.id);
  assert.equal(expired[0].status, "expired");
  assert.equal(store.get(active.id).status, "authorized");
});
