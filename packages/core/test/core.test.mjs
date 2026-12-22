import test from "node:test";
import assert from "node:assert/strict";
import { luhnValid, tokenizeCardPreview, createLinkRequest, createPaymentIntent, transition, createNfcSession } from "../src/index.mjs";

test("luhn accepts known test card and rejects bad number", () => {
  assert.equal(luhnValid("4242 4242 4242 4242"), true);
  assert.equal(luhnValid("4242 4242 4242 4241"), false);
});

test("tokenize preview never returns full PAN", () => {
  const card = tokenizeCardPreview({ pan: "4242424242424242", expiry: "12/30" });
  assert.equal(card.last4, "4242");
  assert.equal(JSON.stringify(card).includes("424242424242"), false);
  assert.equal(card.status, "pending_issuer_verification");
});

test("corporate link request carries dual-approval controls", () => {
  const link = createLinkRequest({ institutionId: "bna", ownerType: "corporate" });
  assert.equal(link.status, "awaiting_bank_consent");
  assert.ok(link.corporateControls.roles.includes("checker"));
});

test("payment state machine blocks illegal jumps", () => {
  const intent = createPaymentIntent({ amountDzd: 1500, method: "nfc", sourceRef: "tok_mock_4242_visa" });
  assert.throws(() => transition(intent, "settled"));
  const ok = transition(transition(intent, "awaiting_user_auth"), "authorized");
  assert.equal(ok.status, "authorized");
});

test("nfc session requires issuer token", () => {
  assert.throws(() => createNfcSession({ deviceTokenRef: "4242424242424242" }));
  assert.equal(createNfcSession({ deviceTokenRef: "tok_mock_4242_visa" }).expiresInSeconds, 60);
});
