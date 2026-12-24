// Mock API — in-memory demo data only. No real money, cards or accounts.
// Not affiliated with SATIM; no full PAN, CVV, or PIN is ever stored.
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import {
  INSTITUTIONS,
  createLinkRequest,
  tokenizeCardPreview,
  createPaymentIntent,
  transition,
  createNfcSession,
  createQrIntentStore,
  assertNoSensitiveCardData,
  QrPaymentError,
} from "../../../packages/core/src/index.mjs";

const DISCLAIMER = "Not affiliated with SATIM; no real payments";
const MAX_BODY_BYTES = 64 * 1024;
const QR_INTENT_ID_RE = /^\/v1\/qr\/payment-intents\/([^/]+)$/;
const QR_INTENT_TRANSITION_RE = /^\/v1\/qr\/payment-intents\/([^/]+)\/transitions$/;

const send = (res, code, body, extraHeaders = {}) => {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", ...extraHeaders });
  res.end(JSON.stringify(body));
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        settled = true;
        reject(new QrPaymentError("PAYLOAD_TOO_LARGE", "حجم الطلب يتجاوز الحد المسموح", 413));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new QrPaymentError("INVALID_JSON", "صيغة JSON غير صالحة", 400));
      }
    });
  });

function getHeaderString(req, name) {
  const val = req.headers[name.toLowerCase()];
  return Array.isArray(val) ? val.join(", ") : val;
}

export function createApiServer({ clock = () => Date.now() } = {}) {
  const state = {
    accounts: [
      { id: "acc_demo_ccp", institutionId: "algerie_poste", ownerType: "individual", label: "CCP ••••1234", balanceDzd: 84500, status: "linked_demo" },
      { id: "acc_demo_bna_corp", institutionId: "bna", ownerType: "corporate", label: "حساب شركة BNA ••••7788", balanceDzd: 1250000, status: "linked_demo" },
    ],
    cards: [],
    payments: [],
    qrIntents: createQrIntentStore({ clock }),
  };

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      const { pathname } = url;

      if (req.method === "GET" && pathname === "/health") {
        return send(res, 200, { ok: true, mode: "mock", disclaimer: DISCLAIMER });
      }
      if (req.method === "GET" && pathname === "/v1/institutions") {
        return send(res, 200, { institutions: INSTITUTIONS });
      }
      if (req.method === "GET" && pathname === "/v1/accounts") {
        return send(res, 200, { accounts: state.accounts });
      }
      if (req.method === "POST" && pathname === "/v1/account-links") {
        const b = await readBody(req);
        return send(res, 201, createLinkRequest(b));
      }
      if (req.method === "POST" && pathname === "/v1/cards/tokenize-preview") {
        const b = await readBody(req);
        if (b && (b.cvv !== undefined || b.cvv2 !== undefined || b.pin !== undefined)) {
          return send(res, 400, { error: "CVV/PIN ممنوعان في هذا النموذج", code: "FORBIDDEN_SENSITIVE_DATA" });
        }
        const card = tokenizeCardPreview(b);
        state.cards.push(card);
        return send(res, 201, card);
      }
      if (req.method === "POST" && pathname === "/v1/payments") {
        const b = await readBody(req);
        let intent = createPaymentIntent(b);
        intent = transition(transition(intent, "awaiting_user_auth"), "authorized");
        state.payments.push(intent);
        return send(res, 201, { ...intent, demo: true });
      }
      if (req.method === "POST" && pathname === "/v1/nfc/sessions") {
        const b = await readBody(req);
        return send(res, 201, createNfcSession(b));
      }

      // v0.2 bounded slice: mock QR payment-intent lifecycle
      if (req.method === "POST" && pathname === "/v1/qr/payment-intents") {
        const b = await readBody(req);
        const idempotencyKey = getHeaderString(req, "idempotency-key");
        const { intent, idempotentReplay } = state.qrIntents.create(b, { idempotencyKey });
        return send(
          res,
          idempotentReplay ? 200 : 201,
          { ...intent, idempotentReplay },
          {
            "idempotency-key": intent.idempotencyKey,
            "idempotency-replayed": String(idempotentReplay),
          },
        );
      }

      if (req.method === "GET" && pathname === "/v1/qr/payment-intents") {
        const status = url.searchParams.get("status") || undefined;
        const intents = state.qrIntents.list({ status });
        return send(res, 200, { intents, mode: "mock", disclaimer: DISCLAIMER });
      }

      const idMatch = pathname.match(QR_INTENT_ID_RE);
      if (req.method === "GET" && idMatch) {
        const id = decodeURIComponent(idMatch[1]);
        const intent = state.qrIntents.get(id);
        if (!intent) {
          return send(res, 404, { error: "نية الدفع غير موجودة", code: "INTENT_NOT_FOUND" });
        }
        return send(res, 200, intent);
      }

      const transitionMatch = pathname.match(QR_INTENT_TRANSITION_RE);
      if (req.method === "POST" && transitionMatch) {
        const id = decodeURIComponent(transitionMatch[1]);
        const b = await readBody(req);
        if (!b || typeof b !== "object" || Array.isArray(b)) {
          throw new QrPaymentError("INVALID_PAYLOAD", "جسم الطلب يجب أن يكون كائناً صالحاً", 400);
        }
        assertNoSensitiveCardData(b);
        const idempotencyKey = getHeaderString(req, "idempotency-key");
        const { intent, idempotentReplay } = state.qrIntents.transition(id, b.status, {
          reason: b.reason,
          expectedStatus: b.expectedStatus,
          idempotencyKey,
        });
        const headers = idempotencyKey
          ? { "idempotency-key": idempotencyKey.trim(), "idempotency-replayed": String(idempotentReplay) }
          : {};
        return send(res, 200, { ...intent, idempotentReplay }, headers);
      }

      return send(res, 404, { error: "not_found" });
    } catch (e) {
      if (e instanceof QrPaymentError) {
        return send(res, e.httpStatus, { error: e.message, code: e.code });
      }
      return send(res, 400, { error: e.message });
    }
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT || 8787);
  createApiServer().listen(port, () => console.log(`SATIM Pay mock API on http://localhost:${port}`));
}
