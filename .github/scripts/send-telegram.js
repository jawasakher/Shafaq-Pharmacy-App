#!/usr/bin/env node
const https = require('https');
const http = require('http');

async function sendTelegramNotification() {
  const botToken = process.env.BOT_TOKEN || '';
  const chatId = process.env.CHAT_ID || '';
  const appVersion = process.env.APP_VERSION || '1.0.7';
  const downloadUrl = process.env.DOWNLOAD_URL || 'https://github.com/jawasakher/Shafaq-Pharmacy-App/releases/latest';

  if (!botToken && !chatId) {
    console.log('::notice::Telegram notification SKIPPED: Both TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are unconfigured. APK release was successfully built and published.');
    process.exit(0);
  } else if (!botToken) {
    console.log('::warning::Telegram notification NOT DELIVERED / FAILED: TELEGRAM_BOT_TOKEN is missing while TELEGRAM_CHAT_ID is present.');
    process.exit(0);
  } else if (!chatId) {
    console.log('::warning::Telegram notification NOT DELIVERED / FAILED: TELEGRAM_CHAT_ID is missing while TELEGRAM_BOT_TOKEN is present.');
    process.exit(0);
  }

  const message = `🚀 <b>تحديث جديد لتطبيق شَفَق متاح الآن (APK)</b> 🚀\n\n📦 <b>الإصدار:</b> ${appVersion}\n🔗 <a href="${downloadUrl}">اضغط هنا لتحميل ملف الـ APK المباشر وتثبيته</a>`;

  const postData = new URLSearchParams({
    chat_id: chatId,
    parse_mode: 'HTML',
    text: message,
  }).toString();

  const apiHost = process.env.TELEGRAM_API_HOST || 'api.telegram.org';
  const apiPort = process.env.TELEGRAM_API_PORT ? parseInt(process.env.TELEGRAM_API_PORT, 10) : 443;
  const client = process.env.TELEGRAM_API_PORT ? http : https;

  console.log('DEBUG RUNTIME:', { apiHost, apiPort, hasPortEnv: !!process.env.TELEGRAM_API_PORT });

  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded',
    'Content-Length': Buffer.byteLength(postData),
  };

  if (process.env.TEST_HTTP_CODE) {
    headers['x-test-code'] = process.env.TEST_HTTP_CODE;
  }
  if (process.env.TEST_RESPONSE_BODY) {
    headers['x-test-body'] = process.env.TEST_RESPONSE_BODY;
  }

  const options = {
    hostname: apiHost,
    port: apiPort,
    path: `/bot${encodeURIComponent(botToken)}/sendMessage`,
    method: 'POST',
    headers,
    timeout: 3000,
  };

  try {
    const responseBody = await new Promise((resolve, reject) => {
      const req = client.request(options, (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          resolve({ statusCode: res.statusCode, body: data });
        });
      });

      req.on('error', (err) => {
        reject(err);
      });
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Request timeout'));
      });

      req.write(postData);
      req.end();
    });

    if (responseBody.statusCode < 200 || responseBody.statusCode > 299) {
      console.log(`::warning::Telegram notification NOT DELIVERED / FAILED: HTTP error status ${responseBody.statusCode}.`);
      process.exit(0);
    }

    let payload;
    try {
      payload = JSON.parse(responseBody.body);
    } catch (e) {
      console.log(`::warning::Telegram notification NOT DELIVERED / FAILED: Invalid JSON response from Telegram API (${e.message}).`);
      process.exit(0);
    }

    if (!payload || payload.ok !== true) {
      console.log('::warning::Telegram notification NOT DELIVERED / FAILED: Telegram API rejected the message.');
      process.exit(0);
    }

    console.log('ACCEPTED BY TELEGRAM API');
    process.exit(0);
  } catch (err) {
    console.log(`::warning::Telegram notification NOT DELIVERED / FAILED: Network failure or timeout (${err.message}).`);
    process.exit(0);
  }
}

if (require.main === module) {
  sendTelegramNotification();
}

module.exports = { sendTelegramNotification };
