import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");

test("QR demo panel is wired with mock lifecycle states", () => {
  for (const id of ["qrPanel","qrAmount","qrCreate","qrScan","qrAuth","qrCapture","qrCancel","qrExpire","qrCount","qrMeta"]) {
    assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
  }
  for (const state of ["created","scanned","authorized","captured","cancelled","expired"]) {
    assert.ok(html.includes(state), `missing state ${state}`);
  }
  assert.ok(html.includes("idempotency_key"));
  assert.ok(html.includes("expires_at"));
});

test("QR demo is declared mock-only and not a scannable production code", () => {
  assert.ok(html.includes("محاكاة داخلية معلنة"));
  assert.ok(html.includes("ليس رمز QR قابلاً للمسح"));
  assert.ok(html.includes("لا مال حقيقي تحرك"));
  assert.ok(!html.includes("data:image"));
});
