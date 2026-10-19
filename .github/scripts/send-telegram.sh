#!/usr/bin/env bash
set -euo pipefail

BOT_TOKEN="${BOT_TOKEN:-}"
CHAT_ID="${CHAT_ID:-}"
APP_VERSION="${APP_VERSION:-1.0.7}"
DOWNLOAD_URL="${DOWNLOAD_URL:-https://github.com/jawasakher/Shafaq-Pharmacy-App/releases/latest}"
CURL_BIN="${CURL_BIN:-curl}"

if [[ -z "$BOT_TOKEN" && -z "$CHAT_ID" ]]; then
  echo "::notice::Telegram notification SKIPPED: Both TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are unconfigured. APK release was successfully built and published."
  exit 0
elif [[ -z "$BOT_TOKEN" ]]; then
  echo "::warning::Telegram notification NOT DELIVERED / FAILED: TELEGRAM_BOT_TOKEN is missing while TELEGRAM_CHAT_ID is present."
  exit 0
elif [[ -z "$CHAT_ID" ]]; then
  echo "::warning::Telegram notification NOT DELIVERED / FAILED: TELEGRAM_CHAT_ID is missing while BOT_TOKEN is present."
  exit 0
fi

MESSAGE="🚀 <b>تحديث جديد لتطبيق شَفَق متاح الآن (APK)</b> 🚀

📦 <b>الإصدار:</b> ${APP_VERSION}
🔗 <a href=\"$DOWNLOAD_URL\">اضغط هنا لتحميل ملف الـ APK المباشر وتثبيته</a>"

set +e
HTTP_OUTPUT="$(mktemp)"
CURL_EXIT=0
HTTP_CODE="$("$CURL_BIN" --silent --show-error --output "$HTTP_OUTPUT" --write-out "%{http_code}" --max-time 30 -X POST "https://api.telegram.org/bot${BOT_TOKEN}/sendMessage" \
  --data-urlencode "chat_id=${CHAT_ID}" \
  --data-urlencode "parse_mode=HTML" \
  --data-urlencode "text=$MESSAGE")" || CURL_EXIT=$?
set -e

if [[ "$CURL_EXIT" -ne 0 ]]; then
  echo "::warning::Telegram notification NOT DELIVERED / FAILED: Network failure or timeout (curl exit code $CURL_EXIT)."
  rm -f "$HTTP_OUTPUT"
  exit 0
fi

if [[ "$HTTP_CODE" -lt 200 || "$HTTP_CODE" -gt 299 ]]; then
  echo "::warning::Telegram notification NOT DELIVERED / FAILED: HTTP error status $HTTP_CODE."
  rm -f "$HTTP_OUTPUT"
  exit 0
fi

RESPONSE="$(cat "$HTTP_OUTPUT")"
rm -f "$HTTP_OUTPUT"

node -e '
const rawResp = process.argv[1];
try {
    const payload = JSON.parse(rawResp);
    if (!payload || payload.ok !== true) {
        console.log("::warning::Telegram notification NOT DELIVERED / FAILED: Telegram API rejected the message.");
        process.exit(0);
    }
    console.log("ACCEPTED BY TELEGRAM API");
} catch (e) {
    console.log("::warning::Telegram notification NOT DELIVERED / FAILED: Invalid JSON response from Telegram API (" + e.message + ").");
    process.exit(0);
}
' "$RESPONSE"
