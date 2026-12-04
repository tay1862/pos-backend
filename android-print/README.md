# Supson Print — Android manager pilot

Native Android companion for the **one designated Manager phone**. Other staff may use the web/PWA, including on iPhone; they do not need this APK. The app is a manual print transport, not a second POS, server, payment processor or print-job acknowledgement service.

## Supported in source vs. verified hardware

- Implemented: paired Bluetooth **Classic SPP/RFCOMM** thermal printers that accept ESC/POS raster command `GS v 0`; candidate profiles 58 mm / 384 dots, compact 80 mm / 512 dots, standard 80 mm / 576 dots, and DPDA M804 candidate / 576 dots. Older ESC/POS-compatible clones often use that command, but it is not a guarantee. Printer firmware and usable dot width determine fit.
- **DPDA M804:** [Kming describes an M804 family](https://www.kmingpos.com/High-Speed-Printer-80mm-Bill-Thermal-Receipt-Printer-Machine-Wifi-BT-Pos-Terminal-Receipt-Printer-PG) with a 72 mm print width and an optional USB+Bluetooth variant. This does not establish the exact DPDA firmware, 203 dpi, Classic SPP or cutter support. The 576-dot profile assumes approximately 8 dots/mm; choose 512 if the unit self-test specifies it or the tested wider print clips. Do not infer cutter compatibility from model name or paper width alone.
- **Partial cut:** Disabled by default. The optional 80 mm profiles use Epson-style `GS V 66 n` only, supporting feed settings 0, 16 and 32 device motion units; these are not mm. The Manager must enable a test, see a complete readable receipt and actual cut, and then explicitly mark that physical test. Only then will sales request one partial cut for that same paired printer/profile/feed. 58 mm uses tear/feed only. No automatic retries; change settings or disable cutting if output is wrong.
- Not supported by this build: BLE-only, Wi-Fi/USB, proprietary vendor SDKs and printer status confirmation. A dual Classic/BLE printer must expose the Classic SPP service. Only paired devices are offered; an explicitly LE-only device is hidden. An unknown/dual device is **not** necessarily a printer.
- Android's text shaping rasterizes receipt text, so no Lao printer code page is required. Lao rendering, combining marks, currency, physical margins and speed still need a receipt on the actual Android phone and printer. No printer model is claimed verified yet.
- It signs no server requests, has no Internet permission, and stores no receipt plaintext. Only the selected paired device, width and a bounded history of attempted content hashes stay on the phone. Clipboard/share text can be handled by the Android OS and by the receiving app the employee chooses; share only minimal receipt data. This app's receipt preview is not proof of payment: totals and state come from Supson POS.
- "Sent" means bytes were written, **not** confirmation paper came out. A partial failure is presented as uncertain. There is no automatic retry or backend ACK. An identical receipt attempted previously on that phone requires another confirmation and is marked DUPLICATE. The duplicate guard is local only, bounded, and not a financial control. Use the official server-authorized reprint flow whenever available.

## On a pilot phone

1. Install the locally signed APK on Android 8.0 or newer (pilot sideload only; not published in Google Play). Use only an APK delivered by the trusted project maintainer, and compare its SHA-256 before installing. Keep it off employee phones that should not print.
2. Turn on Bluetooth. Pair the printer in Android Settings. In Supson Print, tap Choose paired printer and allow **Nearby devices** if asked. Select the actual printer, then choose the model's printable width. For the user’s DPDA M804, start with the candidate profile and Auto Cut Off.
3. Load the built-in **NOT A SALE** test receipt, inspect the preview, and press Print and confirm. Verify Lao accents, `₭`, width and that paper feeds. Do not accept a profile without a real print.
4. If the printer has a working built-in cutter, after the feed-only test succeeds enable the 80 mm partial-cut test at feed 0. Press Load test receipt and print. Inspect the physical output and use Confirm paper cut test only if cut and receipt are good. If the cut is too close to text and the printer accepts the command, retest one of the two larger feed settings; if it does not cut, disable it and inspect the supplier manual/firmware rather than blindly retry.
5. In Supson POS on the Android Manager phone, after verifying the issued receipt, use Share receipt and choose Supson Print. If system share is unavailable, copy the Supson receipt envelope, open Supson Print and explicitly tap Paste copied receipt. Press Print and confirm only when the preview matches the original.
6. Pull printer paper/unpower it during a test with synthetic data. Check what actually printed before trying a duplicate. Never take payment again just to produce a receipt.

Browser integration: Share and clipboard are plain text. Use `navigator.share({title: "Supson POS receipt", text: envelope})` from a tap in a supported secure context. Only the POS controls checkout, branch access, and receipt authorization; Supson Print cannot authenticate the sending app or prove payment. The operator must compare the preview and confirm each attempt.

- V1 compatible: `SUPSON-RECEIPT/1\n` + receipt text. An older APK can accept only V1. When sending a quote to an older APK, explicitly include NOT PAID in the receipt text.
- V2 (APK 0.3.0+) supports `SUPSON-RECEIPT/2\nPAID\n` or `SUPSON-RECEIPT/2\nPREVIEW\n`, followed by receipt body. The app adds Lao/English NOT PAID to both ends of a PREVIEW independently of its supplied text. The preview does not enter cutter-test mode.
- Optional V2 logo: insert `LOGO/1 <height> <base64>\n` before the text. Use a centered 192-pixel-wide, 1–96 row monochrome bitmap, packed MSB-first, 24 bytes per row, 1 meaning black. Encode standard Base64 (32 characters per row, with no padding needed). The app only accepts bounded pixels, not image URLs, SVG, files, or control bytes. Leave the logo out if the POS cannot prepare it safely.
- Use server-authoritative LAK strings, receipt identifiers and item labels; never include secrets, card data, or customer contact details. An unrelated share and unsupported printer control sequences are rejected; an updated draft or changed printer settings require another review.

## Build and verify

Requires Bash, a local JDK (or Eclipse ECJ and Java), Android Platform 35, Android Build Tools 35.0.0, zip and keytool. The shell build does not need npm, Gradle, Android Studio, or a network connection once these tools are present.

```sh
cd android-print
export ANDROID_SDK_ROOT=/absolute/path/to/android-sdk
./run-tests.sh
./build-apk.sh
sha256sum build/supson-print-pilot.apk
```

When SDK artifacts have been extracted into nonstandard directories, set `BUILD_TOOLS_DIR` and `ANDROID_JAR` instead. For ECJ fallback set `ECJ_JAR`. Default builds are self-signed for local use and keep their key within ignored `build/`. Never include that directory, key, or password in a source release; copy only the APK out. Keep the pilot key private if same-device upgrades are wanted. Before release use a securely managed signing identity (`SUPSON_KEYSTORE`, `SUPSON_KEY_ALIAS`, `SUPSON_STOREPASS`), review compatibility/release target policy and test real hardware. Do not repurpose the local pilot signer as a production signing identity.

Verified in cloud: 73 JVM receipt/preview/logo/raster/cutter assertions for four profiles and APK compilation, package and signature checks. Not verified: Android installation, app launch/share chooser on a physical phone, actual Classic connection, print output, and any printer model. Record model, width, Manager device/OS, receipt type, expected vs. observed, duplicate check, result and evidence when the physical pilot runs.

References: [Android Bluetooth permissions](https://developer.android.com/develop/connectivity/bluetooth/bt-permissions), [Android receiving shared data](https://developer.android.com/training/sharing/receive), [Epson GS v 0 notice and format](https://download4.epson.biz/sec_pubs/pos/reference_en/escpos/gs_lv_0.html), [Epson GS V feed and cut](https://download4.epson.biz/sec_pubs/pos/reference_en/escpos/gs_cv.html).
