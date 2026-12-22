// Card helpers — FORMAT ONLY. Never persist a full PAN, CVV or PIN.
// In production the PAN goes directly to the issuer/TSP vault over a
// certified channel and only a device token + last4 come back.

const NETWORKS = [
  { id: "visa", label: "Visa", test: (d) => /^4/.test(d), lengths: [13, 16, 19] },
  { id: "mastercard", label: "Mastercard", test: (d) => /^(5[1-5]|2[2-7])/.test(d), lengths: [16] },
  { id: "amex", label: "American Express", test: (d) => /^3[47]/.test(d), lengths: [15] },
  // CIB / Edahabia BIN ranges are issuer-assigned and not published as a
  // single public prefix; production detection must use the official
  // BIN table supplied under agreement with GIE Monétique / issuers.
  { id: "cib", label: "CIB (Algérie)", test: () => false, lengths: [16, 19] },
  { id: "edahabia", label: "Edahabia (Algérie Poste)", test: () => false, lengths: [16, 19] },
];

export function digitsOnly(value = "") {
  return String(value).replace(/\D/g, "");
}

export function luhnValid(value = "") {
  const d = digitsOnly(value);
  if (d.length < 12 || d.length > 19) return false;
  let sum = 0, alt = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = Number(d[i]);
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n; alt = !alt;
  }
  return sum % 10 === 0;
}

export function detectNetwork(value = "", declaredNetwork = null) {
  const d = digitsOnly(value);
  if (declaredNetwork) {
    const found = NETWORKS.find((n) => n.id === declaredNetwork);
    if (found) return { id: found.id, label: found.label, declared: true };
  }
  const found = NETWORKS.find((n) => n.test(d) && n.lengths.includes(d.length));
  return found
    ? { id: found.id, label: found.label, declared: false }
    : { id: "unknown", label: "بطاقة غير معروفة الشبكة", declared: false };
}

/** Returns only safe-to-store metadata. The full PAN is dropped here. */
export function tokenizeCardPreview({ pan, expiry, declaredNetwork = null }) {
  const d = digitsOnly(pan);
  if (!luhnValid(d)) throw new Error("رقم بطاقة غير صالح شكلياً (Luhn)");
  if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(expiry || "")) throw new Error("تاريخ انتهاء غير صالح MM/YY");
  const network = detectNetwork(d, declaredNetwork);
  return {
    // Placeholder: production value is issued by the issuer/TSP, never derived from PAN locally.
    deviceTokenRef: `tok_mock_${d.slice(-4)}_${network.id}`,
    network: network.id,
    networkLabel: network.label,
    last4: d.slice(-4),
    expiry,
    masked: `•••• •••• •••• ${d.slice(-4)}`,
    status: "pending_issuer_verification",
  };
}

export const SUPPORTED_CARD_TYPES = [
  "cib", "edahabia", "visa", "mastercard", "amex",
  "cib_corporate", "prepaid", "virtual",
];
