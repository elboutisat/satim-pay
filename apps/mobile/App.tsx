import React, { useState } from "react";
import { View, Text, Pressable, StyleSheet, I18nManager } from "react-native";

// Prototype UI only — all balances/cards below are demo data.
I18nManager.allowRTL(true);

const DEMO_CARDS = [
  { id: "c1", label: "CIB — BNA", masked: "•••• 4242", kind: "فردية" },
  { id: "c2", label: "الذهبية — بريد الجزائر", masked: "•••• 7788", kind: "CCP" },
  { id: "c3", label: "Mastercard شركة", masked: "•••• 1005", kind: "شركة" },
];

export default function App() {
  const [selected, setSelected] = useState(DEMO_CARDS[0]);
  const [nfc, setNfc] = useState("جاهز — قرّب الهاتف من جهاز الدفع");
  return (
    <View style={styles.screen}>
      <Text style={styles.logo}>SATIM Pay</Text>
      <Text style={styles.sub}>محفظة موحّدة — نموذج تجريبي، لا مدفوعات حقيقية</Text>
      {DEMO_CARDS.map((c) => (
        <Pressable key={c.id} onPress={() => setSelected(c)} style={[styles.card, selected.id === c.id && styles.active]}>
          <Text style={styles.cardTitle}>{c.label} · {c.kind}</Text>
          <Text>{c.masked}</Text>
        </Pressable>
      ))}
      <Pressable style={styles.pay} onPress={() => setNfc("محاكاة NFC: بانتظار بصمة المستخدم… تمت العملية التجريبية ✅")}>
        <Text style={styles.payText}>ادفع بـ NFC — {selected.label}</Text>
      </Pressable>
      <Text style={styles.status}>{nfc}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 24, gap: 14, backgroundColor: "#07130d" },
  logo: { color: "#fff", fontSize: 34, fontWeight: "800" },
  sub: { color: "#b9d6c3" },
  card: { backgroundColor: "#10241a", borderRadius: 18, padding: 18 },
  active: { borderWidth: 2, borderColor: "#d4af37" },
  cardTitle: { color: "#fff", fontWeight: "700", marginBottom: 6 },
  pay: { backgroundColor: "#0a7a44", borderRadius: 16, padding: 18, alignItems: "center" },
  payText: { color: "#fff", fontWeight: "800", fontSize: 17 },
  status: { color: "#e8f3ec", textAlign: "center" },
});
