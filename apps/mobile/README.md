# تطبيق SATIM Pay (React Native — هيكل)

شاشات مخططة: دخول/بصمة، محفظة، حسابات مرتبطة (فردي/شركة)، بطاقاتي، إضافة بطاقة عبر المُصدر، دفع NFC، QR، تحويل، فواتير، سجل، حدود وأمان، لوحة شركة (Maker/Checker).

Android NFC: انظر `android/.../SatimPayHceService.kt` — stub آمن يرفض أي دفع حتى تزويد رسمي بتوكن مُصدر.
iOS: Apple Pay provisioning من المُصدر فقط.
