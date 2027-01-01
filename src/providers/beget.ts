import { AppError, fail } from '../core/errors.js';
import { object } from '../core/validation.js';
import type { HttpTransport } from '../core/validation.js';
import { boundedResponseText } from '../core/response.js';

const API_BASE = 'https://api.beget.com/api/dns/';
const METHODS = new Set(['getData', 'changeRecords']);
export type BegetRecords = Record<string, Record<string, unknown>[]>;
export type ZoneDescription =
  { readable: true; records: BegetRecords } | { readable: false; records: null };
export interface RootZone {
  fqdn: string;
  is_beget_dns: boolean;
  is_under_control: boolean;
}
export interface BegetProvider {
  assertRootZone(domain: string): Promise<RootZone>;
  describe(name: string): Promise<ZoneDescription>;
  replaceTXT(name: string, values: string[]): Promise<void>;
}
type BegetResponse = { ok: true; result: unknown } | { ok: false; code: string };

function parseResponse(value: unknown): BegetResponse {
  const data = object(value, 'BEGET_BAD_RESPONSE');

  // Request failures have no method answer. Never log Beget's free-form error_text.
  if (data.status === 'error') {
    const code = data.error_code;

    if (code === 'AUTH_ERROR') {
      fail(
        'BEGET_AUTH_ERROR',
        'Beget rejected API authentication (AUTH_ERROR).',
        'Check that API authentication is enabled in the Beget control panel. Verify the login, separate API password and IP restrictions.',
      );
    }

    if (typeof code !== 'string' || !code.trim()) {
      fail('BEGET_BAD_RESPONSE', 'Beget returned an error without a valid error code.');
    }

    const reason = code === 'INCORRECT_REQUEST' || code === 'NO_SUCH_METHOD' ? code : 'UNKNOWN';
    fail('BEGET_API_ERROR', `Beget rejected the API request (${reason}).`);
  }

  const answer = object(data.answer, 'BEGET_BAD_RESPONSE');

  if (
    data.status !== 'success' ||
    data.error_code !== undefined ||
    answer.error_code !== undefined
  ) {
    fail('BEGET_BAD_RESPONSE', 'Invalid Beget request status or error fields.');
  }

  const errors = answer.errors;

  if (answer.status === 'success') {
    if (errors !== undefined && (!Array.isArray(errors) || errors.length)) {
      fail('BEGET_BAD_RESPONSE', 'Beget reported both success and errors.');
    }

    return { ok: true, result: answer.result };
  }

  if (answer.status !== 'error' || !Array.isArray(errors) || !errors.length) {
    fail('BEGET_BAD_RESPONSE', 'Invalid Beget method status or error list.');
  }

  // Only unambiguous METHOD_FAILED permits trying a parent zone or an unreadable inventory.
  const codes = errors.map((entry: unknown) => {
    const code = object(entry, 'BEGET_BAD_RESPONSE').error_code;

    if (typeof code !== 'string' || !/^[A-Z][A-Z_0-9]{0,63}$/.test(code)) {
      fail('BEGET_BAD_RESPONSE', 'Invalid Beget method error code.');
    }

    return code;
  });

  return { ok: false, code: codes.find((code) => code !== 'METHOD_FAILED') ?? 'METHOD_FAILED' };
}

function zoneFlag(value: unknown): boolean {
  if (value !== true && value !== false && value !== 1 && value !== 0) {
    fail('BEGET_BAD_RESPONSE', 'Missing or invalid Beget DNS management flag.');
  }

  return Boolean(value);
}

/** An independent allowlist protects DNS against mistakes in the caller. */
export class BegetClient implements BegetProvider {
  private readonly username: string;
  private readonly password: string;
  private readonly allowedNames: Set<string>;
  private readonly transport: HttpTransport;

  constructor({
    username,
    password,
    allowedNames,
    transport = fetch,
  }: {
    username: string;
    password: string;
    allowedNames: string[];
    transport?: HttpTransport;
  }) {
    if (!username || !password) {
      fail('BEGET_CREDENTIALS_MISSING', 'Credentials are required.');
    }

    if (!allowedNames.length || new Set(allowedNames).size !== allowedNames.length) {
      fail('BEGET_ALLOWLIST_INVALID', 'Distinct DNS names must be explicitly allowed.');
    }

    this.username = username;
    this.password = password;
    this.allowedNames = new Set(allowedNames);
    this.transport = transport;
  }

  async call(method: string, data: Record<string, unknown>): Promise<BegetResponse> {
    if (!METHODS.has(method)) {
      fail('BEGET_METHOD_DENIED', 'Unsupported Beget API method.');
    }

    const body = new URLSearchParams({
      login: this.username,
      passwd: this.password,
      input_format: 'json',
      output_format: 'json',
      input_data: JSON.stringify(data),
    });
    let text: string;
    const signal = AbortSignal.timeout(20000);

    try {
      const response = await this.transport(`${API_BASE}${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
        signal,
        redirect: 'error',
      });

      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        fail(
          method === 'getData' && (response.status === 429 || response.status >= 500)
            ? 'BEGET_READ_RETRYABLE'
            : 'BEGET_HTTP_ERROR',
          `Beget returned HTTP ${response.status}.`,
          'Check account credentials and Beget API status.',
        );
      }

      text = await boundedResponseText(response, signal);
    } catch (cause) {
      if (cause instanceof AppError) {
        throw cause;
      }

      throw new AppError(
        method === 'getData' ? 'BEGET_READ_RETRYABLE' : 'BEGET_NETWORK_ERROR',
        `Beget ${method} request failed.`,
        {
          hint:
            method === 'getData'
              ? 'Check HTTPS connectivity to the Beget API.'
              : 'The DNS mutation outcome may be unknown. Check connectivity and inspect the recovery journal before retrying.',
          cause,
        },
      );
    }

    let dataJson: unknown;

    try {
      dataJson = JSON.parse(text);
    } catch (cause) {
      throw new AppError('BEGET_BAD_RESPONSE', 'Beget returned invalid JSON.', { cause });
    }

    return parseResponse(dataJson);
  }

  async assertRootZone(domain: string): Promise<RootZone> {
    const response = await this.call('getData', { fqdn: domain });

    if (!response.ok) {
      throw new AppError(
        'BEGET_ROOT_NOT_MANAGED',
        `Beget did not confirm management of ${domain} (${response.code}).`,
        { cause: response.code === 'METHOD_FAILED' ? 'zone-unavailable' : 'provider-error' },
      );
    }

    const root = object(response.result, 'BEGET_BAD_RESPONSE');
    const delegated = zoneFlag(root.is_beget_dns);
    const managed = zoneFlag(root.is_under_control);

    if (!delegated || !managed) {
      throw new AppError(
        'BEGET_ROOT_NOT_MANAGED',
        `Beget did not confirm management of ${domain}.`,
        { cause: 'zone-not-controlled', hint: 'Check delegation, API access and domain spelling.' },
      );
    }

    return { fqdn: domain, is_beget_dns: true, is_under_control: true };
  }

  async describe(name: string): Promise<ZoneDescription> {
    const response = await this.call('getData', { fqdn: name });

    if (response.ok) {
      const result = object(response.result, 'BEGET_BAD_RESPONSE');

      if (result.records === undefined || result.records === null) {
        return { readable: false, records: null };
      }

      const raw = object(
        Array.isArray(result.records) && result.records.length === 0 ? {} : result.records,
        'BEGET_BAD_RESPONSE',
      );
      const records: BegetRecords = Object.create(null) as BegetRecords;

      for (const [type, entries] of Object.entries(raw)) {
        if (!Array.isArray(entries)) {
          fail('BEGET_BAD_RESPONSE', 'Invalid DNS record list.');
        }

        records[type] = entries.map((entry: unknown) => object(entry, 'BEGET_BAD_RESPONSE'));
      }

      return { readable: true, records };
    }

    if (response.code === 'METHOD_FAILED') {
      return { readable: false, records: null };
    }

    fail(
      'BEGET_GETDATA_FAILED',
      `Beget getData rejected ${name} (${response.code}).`,
      'Verify domain permissions and the DNS zone in Beget.',
    );
  }

  async replaceTXT(name: string, values: string[]): Promise<void> {
    if (!this.allowedNames.has(name)) {
      fail('DNS_NAME_NOT_ALLOWED', `Beget TXT modification is not allowed for ${name}.`);
    }

    if (
      values.length > 10 ||
      new Set(values).size !== values.length ||
      values.some((value) => !/^[-_A-Za-z0-9]{10,256}$/.test(value))
    ) {
      fail('BEGET_TXT_INVALID', 'Invalid TXT token set (maximum 10 distinct base64url tokens).');
    }

    // changeRecords replaces ALL record types at this name, including non-TXT records.
    const records = { TXT: values.map((value) => ({ priority: 10, value })) };
    const response = await this.call('changeRecords', { fqdn: name, records });

    if (!response.ok || response.result !== true) {
      fail(
        'BEGET_CHANGE_FAILED',
        `Beget changeRecords rejected ${name} (${response.ok ? 'UNKNOWN' : response.code}).`,
        'The request may have changed DNS even if its response failed; inspect the recovery journal.',
      );
    }
  }
}
