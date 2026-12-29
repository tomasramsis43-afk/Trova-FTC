# دليل التحديث التلقائي المؤمَّن (تطبيق سطح المكتب FTC2)

## الفكرة باختصار

- التطبيق المثبّت (v1.1.9 أو أحدث) يفحص أحدث إصدار على GitHub Releases تلقائياً بعد 10 ثوانٍ من التشغيل ثم كل 6 ساعات (`electron-desktop/updater.js`).
- لا يُقبل أي إصدار إلا إذا احتوى على أصل باسم `latest.json` внутриه توقيع **Ed25519** صحيح بالمفتاح الخاص للإصدار، مطابق للمفتاح العام المثبّت داخل التطبيق (`electron-desktop/update-pubkey.pem`).
- النص الموقّع (`payload`) يتضمن: رقم الإصدار، ملاحظات الإصدار، وقت النشر، وقائمة ملفات المثبّت باسم كل ملف وحجمه وبصمة **SHA-256**.
- التطبيق يطابق الحجم والبصمة مع أصل GitHub الرسمي (`size` و`digest`)، ثم ينزّل الملف في `%LOCALAPPDATA%\FTC2\updates` ويتحقق منها مرة أخرى أثناء التنزيل وبعد اكتماله **وقبل تشغيل المثبّت**.
- التثبيت لا يحدث تلقائياً أبداً: يحتاج ضغطة المستخدم على «تثبيت التحديث وإعادة التشغيل»، ثم يُشغَّل المثبّت بصلاحيات المدير:
  `FTC2.Setup.x.y.z.exe --updated --force-run /S`.
- أي تعديل على `latest.json` أو ملف المثبّت بعد التوقيع يُرفض، ولا تُقبل إلا عناوين GitHub الرسمية (`api.github.com`, `github.com`, `objects.githubusercontent.com`, `release-assets.githubusercontent.com`).

## إعداد السرّ في GitHub (مرة واحدة)

اسم السرّ: **`UPDATE_PRIVATE_KEY`** في `Settings → Secrets and variables → Actions`.

قيمته هي محتوى ملف المفتاح الخاص Ed25519 (PEM بصيغة PKCS#8) المطابق للمفتاح العام الموجود في `electron-desktop/update-pubkey.pem`، إمّا نصاً مباشراً:

```
-----BEGIN PRIVATE KEY-----
...
-----END PRIVATE KEY-----
```

أو base64 لنفس المحتوى (سطر واحد).

> ⚠️ **مهم:** التطبيق المثبّت v1.1.9 يثق فقط بالمفتاح العام الموجود في `electron-desktop/update-pubkey.pem`. يجب أن يكون السرّ هو **نفس** المفتاح الخاص المقابل لهذا المفتاح العام.
> - إن كان المفتاح الخاص مفقوداً فلا يمكن توليد `latest.json` مقبولاً لهذه النسخ: أنشئ زوج مفاتيح جديداً بـ `node tools/update-signing.js keygen` (سيحدّث `update-pubkey.pem`)، ثم أصدر إصداراً جديداً يحتوي المفتاح العام الجديد؛ النسخ الأقدم تحتاج تثبيتاً يدوياً لمرة واحدة.
> - عند تدوير المفتاح لاحقاً يجب نشر نسخة تحتوي المفتاح العام الجديد أولاً، ثم استخدام المفتاح الخاص الجديد في السرّ.

## ماذا يحدث في البناء (CI)

`.github/workflows/build-electron.yml` ينفّذ بعد `electron-builder`:

```powershell
node tools/update-signing.js release-manifest electron-desktop/dist
```

فيُنشئ `electron-desktop/dist/latest.json` ويُرفَق مع ملف `FTC2.Setup.<version>.exe` في الإصدار المنشور على GitHub (ويُرْفَض البناء إذا لم يكن السرّ `UPDATE_PRIVATE_KEY` مضبوطاً).

## إصدار تحديث جديد

1. ارفع رقم `version` في `electron-desktop/package.json` (مثلاً `1.1.10`).
2. ادفع التعديلات إلى `main` — سيبني الـ Workflow المثبّت ويوقّع `latest.json` وينشر الإصدار تلقائياً.
3. المستخدمون على v1.1.9 أو أحدث سيرون إشعار التحديث في «الإعدادات ← النسخ الاحتياطي والبيانات ← تحديث البرنامج»، وينزّلونه ويطبقونه بضغطة واحدة بعد موافقة UAC.

## توقيع محلي (اختياري للمسؤول)

```powershell
# وجود المفتاح الخاص في .update-private.pem (أو متغير البيئة UPDATE_PRIVATE_KEY_FILE)
node tools/update-signing.js release-manifest electron-desktop\dist
# ملاحظات إصدار مخصّصة:
$env:UPDATE_RELEASE_NOTES = "ما الجديد في هذا الإصدار..."
node tools/update-signing.js release-manifest electron-desktop\dist
```

## التحقق من سلامة البيان يدوياً

```js
const updater = require('./electron-desktop/updater.js');
const fs = require('fs');
const pem = fs.readFileSync('./electron-desktop/update-pubkey.pem', 'utf8');
const res = updater.verifySignedManifest(fs.readFileSync('./electron-desktop/dist/latest.json', 'utf8'), updater.loadPublicKey(pem));
console.log(res);
```
