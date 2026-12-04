#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
SOURCES=(src/main/java/org/supson/print/{ReceiptText,EscPos,PrinterProfile}.java src/test/java/org/supson/print/ReceiptProtocolTest.java)
if command -v javac >/dev/null; then
  javac --release 8 -encoding UTF-8 -d "$tmp" "${SOURCES[@]}"
elif [[ -n "${ECJ_JAR:-}" ]]; then
  java -jar "$ECJ_JAR" -8 -encoding UTF-8 -proc:none -d "$tmp" "${SOURCES[@]}"
else
  echo 'A JDK with javac or ECJ_JAR is required.' >&2; exit 1
fi
java -cp "$tmp" org.supson.print.ReceiptProtocolTest
