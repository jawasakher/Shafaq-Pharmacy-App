import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

describe('Telegram Notification Script Actual Execution Harness (Mocked curl & Bash)', () => {
  let tempDir: string;
  let scriptPath: string;
  let bashBin: string;

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telegram-mock-'));
    scriptPath = path.resolve(__dirname, '../../../.github/scripts/send-telegram.sh');

    if (process.platform === 'win32') {
      const candidate = 'C:\\Program Files\\Git\\bin\\bash.exe';
      if (fs.existsSync(candidate)) {
        bashBin = candidate;
      } else {
        bashBin = 'bash';
      }
    } else {
      bashBin = 'bash';
    }
  });

  afterAll(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  function createMockCurl(testId: string, behavior: { exitCode?: number; httpCode?: number; responseBody?: string }) {
    const exitCode = behavior.exitCode ?? 0;
    const httpCode = behavior.httpCode ?? 200;
    const body = behavior.responseBody ?? '{"ok":true,"result":{"message_id":123}}';
    const mockPath = path.join(tempDir, `curl_${testId}${process.platform === 'win32' ? '.sh' : ''}`);

    const mockContent = [
      '#!/usr/bin/env bash',
      `EXIT_CODE="${exitCode}"`,
      `HTTP_CODE="${httpCode}"`,
      `BODY='${body.replace(/'/g, "'\\''")}'`,
      'if [ "$EXIT_CODE" -ne 0 ]; then',
      '  echo "Mock curl network error" >&2',
      '  exit "$EXIT_CODE"',
      'fi',
      'OUT_FILE=""',
      'while [[ "$#" -gt 0 ]]; do',
      '  case $1 in',
      '    --output|-o) OUT_FILE="$2"; shift ;;',
      '  esac',
      '  shift',
      'done',
      'if [ -n "$OUT_FILE" ]; then',
      '  printf \'%s\' "$BODY" > "$OUT_FILE"',
      'fi',
      'printf \'%s\' "$HTTP_CODE"',
      'exit 0'
    ].join('\n');

    fs.writeFileSync(mockPath, mockContent, { mode: 0o755 });
    return mockPath.replace(/\\/g, '/');
  }

  function runScript(env: Record<string, string>): { stdout: string; stderr: string; status: number } {
    try {
      const output = execSync(`"${bashBin}" "${scriptPath.replace(/\\/g, '/')}"`, {
        env: {
          ...process.env,
          ...env,
        },
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      return { stdout: output, stderr: '', status: 0 };
    } catch (err: any) {
      return {
        stdout: err.stdout || '',
        stderr: err.stderr || '',
        status: err.status ?? 1,
      };
    }
  }

  it('1. Case: Missing both BOT_TOKEN and CHAT_ID -> SKIPPED (exit 0)', () => {
    const res = runScript({ BOT_TOKEN: '', CHAT_ID: '' });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('SKIPPED');
    expect(res.stdout).toContain('unconfigured');
  });

  it('2. Case: Missing BOT_TOKEN alone -> FAILED/SKIPPED warning (exit 0)', () => {
    const res = runScript({ BOT_TOKEN: '', CHAT_ID: '123456' });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('NOT DELIVERED / FAILED');
    expect(res.stdout).toContain('BOT_TOKEN is missing');
  });

  it('3. Case: Missing CHAT_ID alone -> FAILED/SKIPPED warning (exit 0)', () => {
    const res = runScript({ BOT_TOKEN: '123:ABC', CHAT_ID: '' });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('NOT DELIVERED / FAILED');
    expect(res.stdout).toContain('CHAT_ID is missing');
  });

  it('4. Case: Telegram API Success (ok: true) -> ACCEPTED BY TELEGRAM API', () => {
    const curlBin = createMockCurl('case4', { exitCode: 0, httpCode: 200, responseBody: JSON.stringify({ ok: true, result: { message_id: 100 } }) });
    const res = runScript({ BOT_TOKEN: '123:ABC', CHAT_ID: '456789', CURL_BIN: curlBin });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('ACCEPTED BY TELEGRAM API');
  });

  it('5. Case: Telegram API Rejection (ok: false) -> FAILED warning (exit 0)', () => {
    const curlBin = createMockCurl('case5', { exitCode: 0, httpCode: 200, responseBody: JSON.stringify({ ok: false, description: 'Unauthorized token' }) });
    const res = runScript({ BOT_TOKEN: '123:ABC', CHAT_ID: '456789', CURL_BIN: curlBin });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('NOT DELIVERED / FAILED');
    expect(res.stdout).toContain('Telegram API rejected');
  });

  it('6. Case: Invalid JSON response -> FAILED warning (exit 0)', () => {
    const curlBin = createMockCurl('case6', { exitCode: 0, httpCode: 200, responseBody: 'Not a JSON payload' });
    const res = runScript({ BOT_TOKEN: '123:ABC', CHAT_ID: '456789', CURL_BIN: curlBin });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('NOT DELIVERED / FAILED');
    expect(res.stdout).toContain('Invalid JSON');
  });

  it('7. Case: HTTP 401 Unauthorized -> FAILED warning (exit 0)', () => {
    const curlBin = createMockCurl('case7', { exitCode: 0, httpCode: 401, responseBody: 'Unauthorized' });
    const res = runScript({ BOT_TOKEN: '123:ABC', CHAT_ID: '456789', CURL_BIN: curlBin });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('NOT DELIVERED / FAILED');
    expect(res.stdout).toContain('HTTP error status 401');
  });

  it('8. Case: HTTP 500 Internal Server Error -> FAILED warning (exit 0)', () => {
    const curlBin = createMockCurl('case8', { exitCode: 0, httpCode: 500, responseBody: 'Internal Error' });
    const res = runScript({ BOT_TOKEN: '123:ABC', CHAT_ID: '456789', CURL_BIN: curlBin });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('NOT DELIVERED / FAILED');
    expect(res.stdout).toContain('HTTP error status 500');
  });

  it('9. Case: Network failure / timeout -> FAILED warning (exit 0)', () => {
    const curlBin = createMockCurl('case9', { exitCode: 28, httpCode: 0, responseBody: '' });
    const res = runScript({ BOT_TOKEN: '123:ABC', CHAT_ID: '456789', CURL_BIN: curlBin });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('NOT DELIVERED / FAILED');
    expect(res.stdout).toContain('Network failure or timeout');
  });
});
