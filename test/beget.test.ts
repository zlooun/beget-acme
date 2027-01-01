import type { HttpTransport } from '../src/core/validation.js';
import { string } from '../src/core/validation.js';
import { errorCode } from '../src/core/validation.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { AppError } from '../src/core/errors.js';
import { BegetClient } from '../src/providers/beget.js';

function makeClient(transport: HttpTransport) {
  return new BegetClient({
    username: 'api-login',
    password: 'special&secret=1',
    allowedNames: ['_acme-challenge.example.com'],
    transport,
  });
}

test('Beget uses form POST, no credentials in URL, exact TXT payload', async () => {
  let request: { url: string; options: RequestInit } | undefined;
  const client = makeClient(async (url, options) => {
    request = { url, options };

    return Response.json({ status: 'success', answer: { status: 'success', result: true } });
  });
  await client.replaceTXT('_acme-challenge.example.com', ['token-abc123456', 'token-def123456']);
  assert(request);
  assert.equal(request.url, 'https://api.beget.com/api/dns/changeRecords');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.redirect, 'error');
  assert(!request.url.includes('secret'));
  assert(request.options.body instanceof URLSearchParams);
  const form = request.options.body;
  assert.equal(form.get('passwd'), 'special&secret=1');
  assert.deepEqual(JSON.parse(string(form.get('input_data'))) as unknown, {
    fqdn: '_acme-challenge.example.com',
    records: {
      TXT: [
        { priority: 10, value: 'token-abc123456' },
        { priority: 10, value: 'token-def123456' },
      ],
    },
  });
});

test('guard refuses apex and arbitrary DNS names before contacting Beget', async () => {
  const client = makeClient(async () => {
    throw Error('must not call');
  });
  await assert.rejects(client.replaceTXT('example.com', ['token-abc123456']), /not allowed/);
  await assert.rejects(client.replaceTXT('www.example.com', []), /not allowed/);
});

test('Beget AUTH_ERROR without an answer gives safe guidance for reads and writes', async () => {
  const client = makeClient(async () =>
    Response.json({
      status: 'error',
      error_code: 'AUTH_ERROR',
      error_text: 'Invalid password for api-login: special&secret=1',
    }),
  );
  const name = '_acme-challenge.example.com';

  function authError(error: unknown) {
    assert(error instanceof AppError);
    assert.equal(error.code, 'BEGET_AUTH_ERROR');
    assert.match(error.message, /AUTH_ERROR/);
    assert.match(error.hint ?? '', /API authentication/);
    assert.match(error.hint ?? '', /API password/);
    assert.doesNotMatch(`${error.message} ${error.hint}`, /api-login|secret|Invalid password/);

    return true;
  }

  await assert.rejects(client.assertRootZone('example.com'), authError);
  await assert.rejects(client.describe(name), authError);
  await assert.rejects(client.replaceTXT(name, ['token-abc123456']), authError);
});

test('request errors cannot be mistaken for an unreadable zone or expose response text', async () => {
  for (const code of ['INCORRECT_REQUEST', 'NO_SUCH_METHOD', 'METHOD_FAILED', 'SECRET_VALUE']) {
    const client = makeClient(async () =>
      Response.json({ status: 'error', error_code: code, error_text: 'secret' }),
    );
    await assert.rejects(client.describe('_acme-challenge.example.com'), (error) => {
      assert(error instanceof AppError);
      assert.equal(error.code, 'BEGET_API_ERROR');
      assert.doesNotMatch(error.message, /secret/i);

      if (code === 'INCORRECT_REQUEST' || code === 'NO_SUCH_METHOD') {
        assert(error.message.includes(code));
      }

      return true;
    });
  }
});

test('malformed Beget responses still fail closed', async () => {
  const errors = [{ error_code: 'METHOD_FAILED' }];

  for (const data of [
    { status: 'success' },
    { status: 'error' },
    { status: 'error', error_code: 42 },
    { status: 'unknown', answer: { status: 'error', errors } },
    { status: 'success', answer: { status: 'unknown', errors } },
    { status: 'success', error_code: 'ACCESS_DENIED', answer: { status: 'error', errors } },
    { status: 'success', answer: { status: 'error', error_code: 'ACCESS_DENIED', errors } },
    { status: 'success', answer: { status: 'error', errors: [] } },
    { status: 'success', answer: { status: 'success', errors, result: {} } },
    { status: 'success', answer: { status: 'error', errors: [...errors, null] } },
  ]) {
    const client = makeClient(async () => Response.json(data));
    const expected = { code: 'BEGET_BAD_RESPONSE' };
    await assert.rejects(client.describe('_acme-challenge.example.com'), expected);
    await assert.rejects(client.assertRootZone('example.com'), expected);
  }
});

test('getData METHOD_FAILED is a known unreadable-zone outcome, not proof of emptiness', async () => {
  const client = makeClient(async () =>
    Response.json({
      status: 'success',
      answer: {
        status: 'error',
        errors: [{ error_code: 'METHOD_FAILED', error_text: 'Failed to get DNS records' }],
      },
    }),
  );
  assert.deepEqual(await client.describe('_acme-challenge.example.com'), {
    readable: false,
    records: null,
  });
});

test('mixed errors never permit an unreadable Beget inventory', async () => {
  const errors = [{ error_code: 'METHOD_FAILED' }, { error_code: 'ACCESS_DENIED' }];

  for (const list of [errors, errors.toReversed()]) {
    const client = makeClient(async () =>
      Response.json({ status: 'success', answer: { status: 'error', errors: list } }),
    );
    await assert.rejects(client.describe('_acme-challenge.example.com'), {
      code: 'BEGET_GETDATA_FAILED',
      message: /ACCESS_DENIED/,
    });
  }
});

test('Beget cancels HTTP error bodies without exposing them or hiding the HTTP status', async () => {
  const denied = makeClient(async () => new Response('secret', { status: 403 }));
  await assert.rejects(denied.assertRootZone('example.com'), {
    code: 'BEGET_HTTP_ERROR',
    message: 'Beget returned HTTP 403.',
  });
  let cancelled = 0;
  const client = makeClient(
    async () =>
      new Response(
        new ReadableStream({
          cancel() {
            cancelled++;
            throw Error('secret');
          },
        }),
        { status: 429 },
      ),
  );
  await assert.rejects(client.describe('_acme-challenge.example.com'), {
    code: 'BEGET_READ_RETRYABLE',
    message: 'Beget returned HTTP 429.',
  });
  await assert.rejects(client.replaceTXT('_acme-challenge.example.com', []), {
    code: 'BEGET_HTTP_ERROR',
    message: 'Beget returned HTTP 429.',
  });
  assert.equal(cancelled, 2);
});

test('interrupted Beget response streams are transport failures, malformed JSON is not', async () => {
  const client = makeClient(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(Error('secret'));
          },
        }),
      ),
  );
  await assert.rejects(client.assertRootZone('example.com'), {
    code: 'BEGET_READ_RETRYABLE',
    hint: 'Check HTTPS connectivity to the Beget API.',
  });
  await assert.rejects(client.replaceTXT('_acme-challenge.example.com', []), (error) => {
    assert.equal(errorCode(error), 'BEGET_NETWORK_ERROR');
    assert(error instanceof AppError);
    assert.doesNotMatch(`${error.message} ${error.hint}`, /secret/);
    assert.match(error.hint ?? '', /unknown/);

    return true;
  });
  const invalid = makeClient(async () => new Response('{'));
  await assert.rejects(invalid.assertRootZone('example.com'), { code: 'BEGET_BAD_RESPONSE' });
});

test('root flags accept documented numeric values and errors preserve sanitized provider code', async () => {
  for (const flag of [1, true]) {
    const client = makeClient(async () =>
      Response.json({
        status: 'success',
        answer: { status: 'success', result: { is_beget_dns: flag, is_under_control: flag } },
      }),
    );
    assert.equal((await client.assertRootZone('example.com')).is_beget_dns, true);
  }

  const denied = makeClient(async () =>
    Response.json({
      status: 'success',
      answer: { status: 'error', errors: [{ error_code: 'ACCESS_DENIED' }] },
    }),
  );
  await assert.rejects(denied.assertRootZone('example.com'), /ACCESS_DENIED/);
  const invalidFlag = makeClient(async () =>
    Response.json({
      status: 'success',
      answer: { status: 'success', result: { is_beget_dns: '1', is_under_control: 0 } },
    }),
  );
  await assert.rejects(invalidFlag.assertRootZone('example.com'), { code: 'BEGET_BAD_RESPONSE' });
});

test('missing record inventory remains unknown; explicit empty inventory is readable', async () => {
  for (const records of [undefined, null, [], {}]) {
    const client = makeClient(async () =>
      Response.json({ status: 'success', answer: { status: 'success', result: { records } } }),
    );
    const description = await client.describe('_acme-challenge.example.com');
    assert.equal(description.readable, records !== undefined && records !== null);
  }

  const invalid = makeClient(async () =>
    Response.json({ status: 'success', answer: { status: 'success', result: { records: [123] } } }),
  );
  await assert.rejects(invalid.describe('_acme-challenge.example.com'), {
    code: 'BEGET_BAD_RESPONSE',
  });
});

test('provider record dictionaries cannot be prototype-mutated by JSON keys', async () => {
  const client = makeClient(
    async () =>
      new Response(
        '{"status":"success","answer":{"status":"success","result":{"records":{"__proto__":[{"value":"unexpected"}]}}}}',
      ),
  );
  const description = await client.describe('_acme-challenge.example.com');
  assert(description.readable);
  assert.equal(Object.getPrototypeOf(description.records), null);
  assert.equal(Object.hasOwn(description.records, '__proto__'), true);
});
