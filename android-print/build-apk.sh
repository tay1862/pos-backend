#!/usr/bin/env bash
# Standalone Android build: SDK Build-tools 35 + Android 35 platform, no Gradle/dependencies.
set -euo pipefail
cd "$(dirname "$0")"
SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}"
BUILD_TOOLS="${BUILD_TOOLS_DIR:-${SDK:+$SDK/build-tools/35.0.0}}"
ANDROID_JAR="${ANDROID_JAR:-${SDK:+$SDK/platforms/android-35/android.jar}}"
OUT="${OUT_DIR:-$PWD/build}"
KEYSTORE="${SUPSON_KEYSTORE:-$OUT/pilot-signing.p12}"
ALIAS="${SUPSON_KEY_ALIAS:-supson-pilot}"
: "${BUILD_TOOLS:?Set ANDROID_SDK_ROOT or BUILD_TOOLS_DIR}"
: "${ANDROID_JAR:?Set ANDROID_SDK_ROOT or ANDROID_JAR}"
if [[ $# -gt 0 ]]; then printf 'Use environment variables documented in the README.\n' >&2; exit 2; fi
for tool in aapt2 d8 apksigner zipalign; do test -x "$BUILD_TOOLS/$tool" || { echo "Missing $tool in BUILD_TOOLS_DIR"; exit 1; }; done
test -f "$ANDROID_JAR"
mkdir -p "$OUT"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/classes" "$tmp/dex"
mapfile -t SOURCES < <(find src/main/java -name '*.java' | sort)
if command -v javac >/dev/null; then
  javac --release 8 -encoding UTF-8 -proc:none -cp "$ANDROID_JAR" -d "$tmp/classes" "${SOURCES[@]}"
elif [[ -n "${ECJ_JAR:-}" ]]; then
  java -jar "$ECJ_JAR" -8 -encoding UTF-8 -proc:none -classpath "$ANDROID_JAR" -d "$tmp/classes" "${SOURCES[@]}"
else
  echo 'A JDK with javac or a local ECJ compiler jar (ECJ_JAR) is required.' >&2; exit 1
fi
"$BUILD_TOOLS/aapt2" compile --dir src/main/res -o "$tmp/resources.zip"
"$BUILD_TOOLS/aapt2" link -I "$ANDROID_JAR" --manifest src/main/AndroidManifest.xml \
  --version-code 2 --version-name 0.2.0-pilot -o "$tmp/unsigned.apk" "$tmp/resources.zip"
(cd "$tmp/classes" && zip -qr "$tmp/classes.jar" .)
"$BUILD_TOOLS/d8" --min-api 26 --lib "$ANDROID_JAR" --output "$tmp/dex" "$tmp/classes.jar"
(cd "$tmp/dex" && zip -q -u "$tmp/unsigned.apk" ./*.dex)
"$BUILD_TOOLS/zipalign" -f 4 "$tmp/unsigned.apk" "$tmp/aligned.apk"
# Self-signed pilot by default. Never commit the key. Production signing must be separately managed.
if [[ ! -f "$KEYSTORE" && -z "${SUPSON_KEYSTORE:-}" ]]; then
  umask 077
  export SUPSON_PILOT_PASS='supson-local-pilot-only'
  keytool -genkeypair -storetype PKCS12 -keystore "$KEYSTORE" -alias "$ALIAS" \
    -storepass:env SUPSON_PILOT_PASS -keyalg RSA -keysize 3072 -validity 3650 \
    -dname 'CN=Supson POS local pilot' >/dev/null
fi
if [[ -z "${SUPSON_KEYSTORE:-}" ]]; then
  export SUPSON_PILOT_PASS='supson-local-pilot-only'
  passarg='env:SUPSON_PILOT_PASS'
else
  : "${SUPSON_STOREPASS:?Set SUPSON_STOREPASS for supplied SUPSON_KEYSTORE}"
  passarg='env:SUPSON_STOREPASS'
fi
"$BUILD_TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-key-alias "$ALIAS" --ks-pass "$passarg" \
  --out "$tmp/signed.apk" "$tmp/aligned.apk"
"$BUILD_TOOLS/apksigner" verify --verbose "$tmp/signed.apk"
install -m 0644 "$tmp/signed.apk" "$OUT/supson-print-pilot.apk"
printf 'Built %s\n' "$OUT/supson-print-pilot.apk"
