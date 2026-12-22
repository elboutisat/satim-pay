// Account linking model. Production linking is consent-based (OAuth-like /
// bank-hosted approval + OTP/biometric at the bank). This app must never
// collect bank passwords.

export const INSTITUTIONS = [
  { id: "algerie_poste", label: "بريد الجزائر — CCP / الذهبية", kind: "postal" },
  { id: "bna", label: "BNA", kind: "bank" }, { id: "bea", label: "BEA", kind: "bank" },
  { id: "cpa", label: "CPA", kind: "bank" }, { id: "bdl", label: "BDL", kind: "bank" },
  { id: "badr", label: "BADR", kind: "bank" }, { id: "cnep", label: "CNEP Banque", kind: "bank" },
  { id: "al_baraka", label: "Al Baraka", kind: "bank" }, { id: "alsalam", label: "Al Salam", kind: "bank" },
  { id: "agb", label: "AGB", kind: "bank" }, { id: "societe_generale", label: "Société Générale Algérie", kind: "bank" },
  { id: "bnp_paribas", label: "BNP Paribas El Djazaïr", kind: "bank" },
  { id: "natixis", label: "Natixis Algérie", kind: "bank" }, { id: "trust", label: "Trust Bank", kind: "bank" },
  { id: "housing", label: "Housing Bank", kind: "bank" }, { id: "abc", label: "ABC Bank", kind: "bank" },
  { id: "arab_bank", label: "Arab Bank", kind: "bank" }, { id: "fransabank", label: "Fransabank", kind: "bank" },
];

export function createLinkRequest({ institutionId, ownerType, scopes = ["balances", "transactions", "payments"] }) {
  if (!INSTITUTIONS.some((i) => i.id === institutionId)) throw new Error("مؤسسة غير مدعومة بعد");
  if (!["individual", "corporate"].includes(ownerType)) throw new Error("نوع الحساب: individual أو corporate");
  const allowed = ["balances", "transactions", "payments", "statements"];
  const clean = [...new Set(scopes)].filter((s) => allowed.includes(s));
  return {
    id: `link_${institutionId}_${ownerType}`,
    institutionId, ownerType, scopes: clean,
    status: "awaiting_bank_consent", // user approves inside the bank/postal channel
    corporateControls: ownerType === "corporate"
      ? { dualApprovalAboveDzd: 100000, roles: ["admin", "maker", "checker", "viewer"] }
      : null,
  };
}

export function maskAccountRef(ref = "") {
  const d = String(ref).replace(/\s/g, "");
  return d.length <= 4 ? "••••" : `••••${d.slice(-4)}`;
}
