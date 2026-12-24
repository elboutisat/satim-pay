import test from "node:test";
import assert from "node:assert/strict";
import { createApiServer } from "../src/server.mjs";

const BASE_TIME = Date.parse("2026-12-24T12:00:00.000Z");

async function startTestServer(initialNow = BASE_TIME) {
  let currentNow = initialNow;
  const server = createApiServer({ clock: () => currentNow });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    advanceMs(ms) {
      currentNow += ms;
    },
    async request(path, { method = "GET", headers = {}, body } = {}) {
      const init = { method, headers: { ...headers } };
      if (body !== undefined) {
        init.headers["content-type"] = "application/json";
        init.body = typeof body === "string" ? body : JSON.stringify(body);
      }
      const res = await fetch(`${baseUrl}${path}`, init);
      const data = await res.json();
      return { status: res.status, headers: res.headers, data };
    },
    async close() {
      await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}

test("GET /health keeps mock mode and not-affiliated-with-SATIM disclaimer", async () => {
  const api = await startTestServer();
  try {
    const res = await api.request("/health");
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    assert.equal(res.data.mode, "mock");
    assert.match(res.data.disclaimer, /Not affiliated with SATIM/i);
  } finally {
    await api.close();
  }
});

test("QR payment-intent HTTP lifecycle: create, idempotency replay/conflict, safe transitions", async () => {
  const api = await startTestServer();
  try {
    const payload = {
      amountDzd: 2450,
      sourceRef: "tok_mock_4242_visa",
      merchant: "مخبزة الجزائر",
      merchantId: "mrc_bakery_01",
      ttlSeconds: 180,
    };

    // Missing Idempotency-Key returns 400.
    const missingKey = await api.request("/v1/qr/payment-intents", { method: "POST", body: payload });
    assert.equal(missingKey.status, 400);
    assert.equal(missingKey.data.code, "IDEMPOTENCY_KEY_REQUIRED");

    // Create returns 201 with Idempotency-Replayed: false.
    const created = await api.request("/v1/qr/payment-intents", {
      method: "POST",
      headers: { "Idempotency-Key": "http-qr-001" },
      body: payload,
    });
    assert.equal(created.status, 201);
    assert.equal(created.headers.get("idempotency-replayed"), "false");
    assert.equal(created.data.status, "created");
    assert.equal(created.data.idempotentReplay, false);
    assert.equal(created.data.mode, "mock");

    const id = created.data.id;

    // Replay with same key and identical payload returns 200 and same ID.
    const replay = await api.request("/v1/qr/payment-intents", {
      method: "POST",
      headers: { "Idempotency-Key": "http-qr-001" },
      body: payload,
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.headers.get("idempotency-replayed"), "true");
    assert.equal(replay.data.id, id);
    assert.equal(replay.data.idempotentReplay, true);

    // Same key with different payload returns 409 conflict.
    const conflict = await api.request("/v1/qr/payment-intents", {
      method: "POST",
      headers: { "Idempotency-Key": "http-qr-001" },
      body: { ...payload, amountDzd: 9999 },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.data.code, "IDEMPOTENCY_CONFLICT");

    // Illegal status jump returns 409.
    const illegal = await api.request(`/v1/qr/payment-intents/${id}/transitions`, {
      method: "POST",
      body: { status: "settled" },
    });
    assert.equal(illegal.status, 409);
    assert.equal(illegal.data.code, "INVALID_TRANSITION");

    // Valid step-by-step transitions with optimistic expectedStatus + transition idempotency.
    const awaiting = await api.request(`/v1/qr/payment-intents/${id}/transitions`, {
      method: "POST",
      headers: { "Idempotency-Key": "step-auth-1" },
      body: { status: "awaiting_user_auth", expectedStatus: "created", reason: "customer_scanned" },
    });
    assert.equal(awaiting.status, 200);
    assert.equal(awaiting.data.status, "awaiting_user_auth");
    assert.equal(awaiting.data.idempotentReplay, false);

    // Retrying the same transition idempotency key replays safely.
    const awaitingReplay = await api.request(`/v1/qr/payment-intents/${id}/transitions`, {
      method: "POST",
      headers: { "Idempotency-Key": "step-auth-1" },
      body: { status: "awaiting_user_auth", expectedStatus: "created", reason: "customer_scanned" },
    });
    assert.equal(awaitingReplay.status, 200);
    assert.equal(awaitingReplay.data.idempotentReplay, true);

    // Completing authorized -> captured -> settled.
    const authorized = await api.request(`/v1/qr/payment-intents/${id}/transitions`, {
      method: "POST",
      body: { status: "authorized", expectedStatus: "awaiting_user_auth" },
    });
    assert.equal(authorized.status, 200);
    assert.equal(authorized.data.status, "authorized");

    const captured = await api.request(`/v1/qr/payment-intents/${id}/transitions`, {
      method: "POST",
      body: { status: "captured" },
    });
    assert.equal(captured.status, 200);

    const settled = await api.request(`/v1/qr/payment-intents/${id}/transitions`, {
      method: "POST",
      body: { status: "settled" },
    });
    assert.equal(settled.status, 200);
    assert.equal(settled.data.status, "settled");
    assert.equal(settled.data.history.length, 5);

    // Fetch by ID and list by status.
    const fetched = await api.request(`/v1/qr/payment-intents/${id}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.data.status, "settled");

    const listSettled = await api.request("/v1/qr/payment-intents?status=settled");
    assert.equal(listSettled.status, 200);
    assert.equal(listSettled.data.intents.length, 1);

    const missing = await api.request("/v1/qr/payment-intents/qri_does_not_exist");
    assert.equal(missing.status, 404);
    assert.equal(missing.data.code, "INTENT_NOT_FOUND");
  } finally {
    await api.close();
  }
});

test("QR payment-intent HTTP expiry enforcement and security guards", async () => {
  const api = await startTestServer();
  try {
    // Rejects PAN/CVV/PIN on create and transitions.
    const rawPan = await api.request("/v1/qr/payment-intents", {
      method: "POST",
      headers: { "Idempotency-Key": "sec-1" },
      body: { amountDzd: 1000, sourceRef: "4242424242424242" },
    });
    assert.equal(rawPan.status, 400);
    assert.equal(rawPan.data.code, "FORBIDDEN_SENSITIVE_DATA");

    const withCvv = await api.request("/v1/qr/payment-intents", {
      method: "POST",
      headers: { "Idempotency-Key": "sec-2" },
      body: { amountDzd: 1000, sourceRef: "tok_mock_4242_visa", cvv: "999" },
    });
    assert.equal(withCvv.status, 400);
    assert.equal(withCvv.data.code, "FORBIDDEN_SENSITIVE_DATA");

    // Malformed JSON returns 400 INVALID_JSON.
    const badJson = await api.request("/v1/qr/payment-intents", {
      method: "POST",
      headers: { "Idempotency-Key": "sec-3" },
      body: "{bad json",
    });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.data.code, "INVALID_JSON");

    // Create intent with 30s TTL.
    const created = await api.request("/v1/qr/payment-intents", {
      method: "POST",
      headers: { "Idempotency-Key": "exp-1" },
      body: { amountDzd: 500, sourceRef: "acc_demo_ccp", ttlSeconds: 30 },
    });
    assert.equal(created.status, 201);
    const id = created.data.id;

    // Sensitive fields rejected in transition payload too.
    const pinInTransition = await api.request(`/v1/qr/payment-intents/${id}/transitions`, {
      method: "POST",
      body: { status: "awaiting_user_auth", pin: "1234" },
    });
    assert.equal(pinInTransition.status, 400);
    assert.equal(pinInTransition.data.code, "FORBIDDEN_SENSITIVE_DATA");

    // Advance past 30s TTL -> non-expiry transition fails with 409 INTENT_EXPIRED.
    api.advanceMs(31_000);
    const lateAuth = await api.request(`/v1/qr/payment-intents/${id}/transitions`, {
      method: "POST",
      body: { status: "awaiting_user_auth" },
    });
    assert.equal(lateAuth.status, 409);
    assert.equal(lateAuth.data.code, "INTENT_EXPIRED");

    // GET reflects expired status with ttl_elapsed history.
    const fetched = await api.request(`/v1/qr/payment-intents/${id}`);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.data.status, "expired");
    assert.equal(fetched.data.history.at(-1).reason, "ttl_elapsed");
  } finally {
    await api.close();
  }
});

test("existing v0.1 API endpoints remain backwards compatible", async () => {
  const api = await startTestServer();
  try {
    const inst = await api.request("/v1/institutions");
    assert.equal(inst.status, 200);
    assert.ok(Array.isArray(inst.data.institutions) && inst.data.institutions.length > 0);

    const cardReject = await api.request("/v1/cards/tokenize-preview", {
      method: "POST",
      body: { pan: "4242424242424242", expiry: "12/30", cvv: "123" },
    });
    assert.equal(cardReject.status, 400);

    const pay = await api.request("/v1/payments", {
      method: "POST",
      body: { amountDzd: 1500, method: "qr", sourceRef: "tok_mock_4242_visa" },
    });
    assert.equal(pay.status, 201);
    assert.equal(pay.data.status, "authorized");
    assert.equal(pay.data.demo, true);
  } finally {
    await api.close();
  }
});
