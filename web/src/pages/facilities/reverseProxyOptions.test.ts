import { describe, expect, it } from 'vitest';
import {
  buildProxyAdvanced,
  countAdvancedSettings,
  emptyProxyAdvancedForm,
  readProxyAdvanced,
  validateProxyAdvanced,
  type ProxyAdvancedForm,
} from './reverseProxyOptions';

describe('reverseProxyOptions', () => {
  it('reads empty/missing options into the inherit defaults', () => {
    expect(readProxyAdvanced(undefined)).toEqual(emptyProxyAdvancedForm());
    expect(readProxyAdvanced({})).toEqual(emptyProxyAdvancedForm());
    // Values that do not belong to the known enums fall back to inherit/off.
    expect(readProxyAdvanced({ gzipMode: 'weird', bufferingMode: 'x', webSocketMode: 'nope' })).toMatchObject({
      gzipMode: 'inherit',
      bufferingMode: 'inherit',
      webSocketMode: 'off',
    });
  });

  it('round-trips every advanced option without losing any field', () => {
    const original = {
      gzipMode: 'on',
      bufferingMode: 'off',
      webSocketMode: 'auto',
      clientMaxBodySizeMb: 64,
      connectTimeoutSeconds: 5,
      readTimeoutSeconds: 300,
      sendTimeoutSeconds: 600,
      requestHeaders: [{ name: 'X-Forwarded-Host', value: 'example.com' }, { name: 'X-Trace', value: 'trace-123' }],
      responseHeaders: [{ name: 'X-Frame-Options', value: 'DENY' }],
    };
    const form = readProxyAdvanced(original);
    expect(validateProxyAdvanced(form)).toEqual({});
    const rebuilt = buildProxyAdvanced(form, original);
    expect(rebuilt).toEqual(original);
    // Editing one field keeps the others intact.
    rebuilt!.readTimeoutSeconds = 301;
    expect(rebuilt!.connectTimeoutSeconds).toBe(5);
    expect(rebuilt!.requestHeaders).toEqual(original.requestHeaders);
  });

  it('keeps unknown/future option fields untouched for lossless round-trips', () => {
    const original = {
      gzipMode: 'off',
      futureFeature: { enabled: true, threshold: 42 },
      retryPolicy: 'idempotent-only',
      requestHeaders: [{ name: 'X-A', value: '1' }],
    } as Record<string, unknown>;
    const form = readProxyAdvanced(original);
    // Changing owned fields must not drop fields this form does not understand.
    const updated: ProxyAdvancedForm = { ...form, gzipMode: 'inherit', bufferingMode: 'on' };
    const rebuilt = buildProxyAdvanced(updated, original) as Record<string, unknown>;
    expect(rebuilt.futureFeature).toEqual({ enabled: true, threshold: 42 });
    expect(rebuilt.retryPolicy).toBe('idempotent-only');
    expect(rebuilt.bufferingMode).toBe('on');
    // Inherited gzip is omitted; the original explicit `off` is replaced.
    expect('gzipMode' in rebuilt).toBe(false);
    expect(rebuilt.requestHeaders).toEqual([{ name: 'X-A', value: '1' }]);
  });

  it('omits defaults and empty numbers/headers when serializing', () => {
    expect(buildProxyAdvanced(emptyProxyAdvancedForm())).toBeUndefined();
    const form: ProxyAdvancedForm = {
      ...emptyProxyAdvancedForm(),
      clientMaxBodySizeMb: '0',
      connectTimeoutSeconds: '0',
      requestHeaders: [{ name: '', value: '' }],
      responseHeaders: [{ name: '   ', value: '   ' }],
    };
    expect(validateProxyAdvanced(form)).toEqual({});
    expect(buildProxyAdvanced(form)).toBeUndefined();
    // Explicit zero behaves like inherit on the wire.
    expect(buildProxyAdvanced({ ...form, clientMaxBodySizeMb: '12' })).toEqual({ clientMaxBodySizeMb: 12 });
  });

  it('validates numeric ranges and rejects non-integers/negatives', () => {
    const form = (patch: Partial<ProxyAdvancedForm>): ProxyAdvancedForm => ({ ...emptyProxyAdvancedForm(), ...patch });
    expect(validateProxyAdvanced(form({ clientMaxBodySizeMb: '10240' }))).toEqual({});
    expect(validateProxyAdvanced(form({ clientMaxBodySizeMb: '10241' })).clientMaxBodySizeMb).toBe('appsUi.validation.outOfRange');
    expect(validateProxyAdvanced(form({ connectTimeoutSeconds: '301' })).connectTimeoutSeconds).toBe('appsUi.validation.outOfRange');
    expect(validateProxyAdvanced(form({ connectTimeoutSeconds: '300' })).connectTimeoutSeconds).toBeUndefined();
    expect(validateProxyAdvanced(form({ readTimeoutSeconds: '3601' })).readTimeoutSeconds).toBe('appsUi.validation.outOfRange');
    expect(validateProxyAdvanced(form({ sendTimeoutSeconds: '3601' })).sendTimeoutSeconds).toBe('appsUi.validation.outOfRange');
    expect(validateProxyAdvanced(form({ readTimeoutSeconds: '3600', sendTimeoutSeconds: '3600' }))).toEqual({});
    for (const bad of ['-1', '1.5', 'abc', '1e3', ' ']) {
      if (bad.trim() === '') continue;
      expect(validateProxyAdvanced(form({ connectTimeoutSeconds: bad })).connectTimeoutSeconds).toBe(
        'appsUi.validation.nonNegativeInteger',
      );
    }
    // Empty string means inherit and is valid.
    expect(validateProxyAdvanced(form({ readTimeoutSeconds: '' }))).toEqual({});
  });

  it('validates custom headers: token names, unique names, value restrictions, empty drafts ignored', () => {
    const withHeaders = (requestHeaders: Array<{ name: string; value: string }>, responseHeaders: Array<{ name: string; value: string }> = []) =>
      validateProxyAdvanced({ ...emptyProxyAdvancedForm(), requestHeaders, responseHeaders });

    expect(withHeaders([{ name: '', value: '' }])).toEqual({});
    expect(withHeaders([{ name: 'X-Trace', value: 'abc' }])).toEqual({});
    // RFC token characters including !#$%&'*+-.^_`|~
    expect(withHeaders([{ name: "X-Custom_1!#$%&'*+-.^_`|~", value: 'ok' }])).toEqual({});
    expect(withHeaders([{ name: 'X Trace', value: 'abc' }]).requestHeaders).toBe('applicationsPage.facilityRecordHeaderInvalid');
    expect(withHeaders([{ name: 'X-Trace', value: 'line1\nline2' }]).requestHeaders).toBe('applicationsPage.facilityRecordHeaderInvalid');
    expect(withHeaders([{ name: 'X-Trace', value: 'a$b' }]).requestHeaders).toBe('applicationsPage.facilityRecordHeaderInvalid');
    expect(withHeaders([{ name: 'X-Trace', value: 'a'.repeat(2048) }])).toEqual({});
    expect(withHeaders([{ name: 'X-Trace', value: 'a'.repeat(2049) }]).requestHeaders).toBe('applicationsPage.facilityRecordHeaderInvalid');
    expect(withHeaders([{ name: 'A'.repeat(128), value: 'v' }])).toEqual({});
    expect(withHeaders([{ name: 'A'.repeat(129), value: 'v' }]).requestHeaders).toBe('applicationsPage.facilityRecordHeaderInvalid');
    // Duplicate names are rejected case-insensitively in each direction.
    expect(withHeaders([{ name: 'X-A', value: '1' }, { name: 'x-a', value: '2' }]).requestHeaders).toBe(
      'applicationsPage.facilityRecordHeaderDuplicate',
    );
    // Empty request header values are allowed; empty response header values are not.
    expect(withHeaders([{ name: 'X-Empty', value: '' }])).toEqual({});
    expect(withHeaders([], [{ name: 'X-Empty', value: '' }]).responseHeaders).toBe('applicationsPage.facilityRecordHeaderInvalid');
    // More than 32 rows is rejected per direction.
    const many = Array.from({ length: 33 }, (_, index) => ({ name: `X-H${index}`, value: 'v' }));
    expect(withHeaders(many).requestHeaders).toBe('applicationsPage.facilityRecordHeadersTooMany');
    expect(withHeaders(many.slice(0, 32))).toEqual({});
  });

  it('counts customized settings for the collapsed summary badge', () => {
    expect(countAdvancedSettings(undefined)).toBe(0);
    expect(countAdvancedSettings({})).toBe(0);
    expect(countAdvancedSettings({ gzipMode: 'inherit', webSocketMode: 'off' })).toBe(0);
    expect(
      countAdvancedSettings({
        gzipMode: 'on',
        bufferingMode: 'off',
        webSocketMode: 'auto',
        clientMaxBodySizeMb: 10,
        connectTimeoutSeconds: 5,
        readTimeoutSeconds: 60,
        sendTimeoutSeconds: 60,
        requestHeaders: [{ name: 'X-A', value: '1' }],
        responseHeaders: [{ name: 'X-B', value: '2' }],
      }),
    ).toBe(9);
  });
});
