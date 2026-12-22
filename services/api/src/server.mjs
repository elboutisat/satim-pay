// Mock API — in-memory demo data only. No real money, cards or accounts.
import { createServer } from "node:http";
import { INSTITUTIONS, createLinkRequest, tokenizeCardPreview, createPaymentIntent, transition, createNfcSession } from "../../../packages/core/src/index.mjs";

const state = {
  accounts: [
    { id: "acc_demo_ccp", institutionId: "algerie_poste", ownerType: "individual", label: "CCP ••••1234", balanceDzd: 84500, status: "linked_demo" },
    { id: "acc_demo_bna_corp", institutionId: "bna", ownerType: "corporate", label: "حساب شركة BNA ••••7788", balanceDzd: 1250000, status: "linked_demo" },
  ],
  cards: [], payments: [],
};

const send = (res, code, body) => { res.writeHead(code, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((resolve) => { let d = ""; req.on("data", (c) => d += c); req.on("end", () => { try { resolve(JSON.parse(d || "{}")); } catch { resolve({}); } }); });

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true, mode: "mock", disclaimer: "Not affiliated with SATIM; no real payments" });
    if (req.method === "GET" && url.pathname === "/v1/institutions") return send(res, 200, { institutions: INSTITUTIONS });
    if (req.method === "GET" && url.pathname === "/v1/accounts") return send(res, 200, { accounts: state.accounts });
    if (req.method === "POST" && url.pathname === "/v1/account-links") {
      const b = await readBody(req); return send(res, 201, createLinkRequest(b));
    }
    if (req.method === "POST" && url.pathname === "/v1/cards/tokenize-preview") {
      const b = await readBody(req);
      if (b.cvv || b.pin) return send(res, 400, { error: "CVV/PIN ممنوعان في هذا النموذج" });
      const card = tokenizeCardPreview(b); state.cards.push(card); return send(res, 201, card);
    }
    if (req.method === "POST" && url.pathname === "/v1/payments") {
      const b = await readBody(req);
      let intent = createPaymentIntent(b);
      intent = transition(transition(intent, "awaiting_user_auth"), "authorized");
      state.payments.push(intent); return send(res, 201, { ...intent, demo: true });
    }
    if (req.method === "POST" && url.pathname === "/v1/nfc/sessions") {
      const b = await readBody(req); return send(res, 201, createNfcSession(b));
    }
    return send(res, 404, { error: "not_found" });
  } catch (e) { return send(res, 400, { error: e.message }); }
}).listen(process.env.PORT || 8787, () => console.log("SATIM Pay mock API on http://localhost:8787"));
