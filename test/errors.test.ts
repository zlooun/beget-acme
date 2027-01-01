import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { messageFor, AppError } from '../src/core/errors.js';

test('CLI errors do not echo unknown arguments in text or JSON logs', () => {
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

  for (const args of [[], ['--json']]) {
    for (const [input, code] of [
      ['--BEGET_PASSWORD=private-value', 'CLI_UNKNOWN_OPTION'],
      ['private-value', 'CLI_UNKNOWN_COMMAND'],
    ] as const) {
      const result = spawnSync(process.execPath, [cli, input, ...args], { encoding: 'utf8' });
      assert.equal(result.status, 1);
      assert(result.stderr.includes(code));
      assert.doesNotMatch(result.stdout + result.stderr, /private-value/);
    }
  }
});

test('ACME NXDOMAIN is human-readable and does not copy the server body', () => {
  const error = new Error(
    'DNS problem: NXDOMAIN looking up TXT for secret.example.com: credentials=private',
  );
  const mapped = messageFor(error);
  assert.equal(mapped.code, 'ACME_DNS_NXDOMAIN');
  assert(!mapped.message.includes('credentials'));
  assert(mapped.hint?.includes('journal'));
});

test('rate-limit errors are classified and raw responses are not logged', () => {
  const error = new Error('429 too many requests: api password hidden');
  const mapped = messageFor(error);
  assert.equal(mapped.code, 'ACME_RATE_LIMIT');
  assert(!mapped.message.includes('password'));
});

test('typed application errors are not wrapped and modified', () => {
  const e = new AppError('DNS_WRITE_DISABLED', 'DNS is disabled');
  assert.equal(messageFor(e), e);
});
