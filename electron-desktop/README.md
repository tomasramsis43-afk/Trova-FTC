# تطبيق سطح المكتب (FTC2 Desktop)

تطبيق Electron يفتح البرنامج في نافذة مستقلة بدل المتصفح، مع نسخة محلية
من الواجهة تتحدّث تلقائياً من السيرفر عند توفر الإنترنت، وتعمل بآخر نسخة
محفوظة عند انقطاع الاتصال (القراءة والكتابة أوفلاين تتم عبر window.storage
الموجود مسبقاً في الواجهة نفسها).

## البناء (على أي جهاز Linux فيه wine، أو أي جهاز Windows)

```bash
npm install
cp -r ../frontend ./app-assets   # نسخ الواجهة الحالية قبل كل بناء
npm run dist                      # ينتج dist/FTC2.Setup.X.X.X.exe
```

`npm run dist` يشغّل تلقائياً `tools/prepare-agent-env.js` الذي يجهّز حزمة وكيل أركان
(`agent-env/deps` لمكتبة playwright و`agent-env/browsers` لمتصفح Chromium) قبل البناء،
فتُضمَّن كاملة داخل المثبّت في `resources/agent-env` وتعمل خاصية «الجلب من أركان» فوراً
بعد أي تثبيت أو إعادة تثبيت للبرنامج. الحزمة كبيرة (~700 ميجا) ولا تُرفع للريبو؛
نفس الخطوة ينفّذها GitHub Actions في `.github/workflows/build-electron.yml`.

ملحوظة: عنوان السيرفر البعيد مضبوط في `main.js` (REMOTE_BASE) وفي أول
تشغيل يُنسخ داخل app-inline.js تلقائياً — لازم يتغيّر يدوياً فقط لو
اتغيّر رابط Render.
