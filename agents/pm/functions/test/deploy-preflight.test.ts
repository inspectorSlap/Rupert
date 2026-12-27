import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
const require = createRequire(import.meta.url);
const { parseEnv, validate } = require('../../scripts/check-deploy-config.cjs');
const { ready } = require('../../scripts/wait-pm-indexes.cjs');
const env = {
  GCHAT_AUTH_MODE: 'workspace-addon', GCHAT_AUTH_AUDIENCE: 'https://example.test/chat',
  GCHAT_SERVICE_ACCOUNT_EMAIL: 'service-123@gcp-sa-gsuiteaddons.iam.gserviceaccount.com',
  GCHAT_ALLOWED_SPACE_NAMES: 'spaces/ABC, ', GCHAT_OPERATOR_USER_NAMES: ' users/123,',
};
describe('deployment safety gates', () => {
  it('accepts populated add-on configuration and blank comma entries', () => expect(validate(env)).toEqual([]));
  it.each(Object.keys(env))('blocks absent %s', key => expect(validate({ ...env, [key]: '' })).not.toEqual([]));
  it.each([
    { GCHAT_AUTH_MODE: 'classic-id-token' }, { GCHAT_AUTH_AUDIENCE: 'http://example.test' },
    { GCHAT_AUTH_AUDIENCE: 'https://user:password@example.test' }, { GCHAT_ALLOWED_SPACE_NAMES: 'spaces/ABC,other' },
    { GCHAT_OPERATOR_USER_NAMES: 'robin@example.test' }, { GCHAT_SERVICE_ACCOUNT_EMAIL: 'someone@example.test' },
  ])('blocks invalid configuration %j', patch => expect(validate({ ...env, ...patch })).not.toEqual([]));
  const reports = {
    PM_EXCHANGE_INVOKER: 'exchange@demo-exchange.iam.gserviceaccount.com', PM_QUERY_POLICY: '{"tables":"all"}',
  };
  it('accepts client reports only when their settings fit together', () => {
    expect(validate({ ...env, ...reports })).toEqual([]);
    expect(validate(parseEnv(Object.entries({ ...env, ...reports }).map(([key, value]) => `${key}='${value}'`).join('\n')))).toEqual([]);
    for (const patch of [{ PM_QUERY_POLICY: '{"tables":["a.b.c"]}' }]) {
      expect(validate({ ...env, ...reports, ...patch })).toEqual([]);
    }
    for (const patch of [
      { PM_EXCHANGE_INVOKER: '' }, { PM_EXCHANGE_INVOKER: 'someone@example.test' },
      { PM_QUERY_POLICY: '' }, { PM_QUERY_POLICY: '{}' }, { PM_QUERY_POLICY: '{"tables":[]}' }, { PM_QUERY_POLICY: '{"tables":""}' },
    ]) {
      expect(validate({ ...env, ...reports, ...patch })).toHaveLength(1);
    }
  });
  it('accepts only a plain HTTPS address for Python requests', () => {
    expect(validate({ ...env, PM_PYTHON_EXCHANGE_URL: 'https://exchange.example.test/exchange' })).toEqual([]);
    for (const url of ['http://exchange.example.test', 'https://user:pass@exchange.example.test', 'exchange']) expect(validate({ ...env, PM_PYTHON_EXCHANGE_URL: url })).toHaveLength(1);
  });
  it('reads quoted dotenv values and rejects ambiguous duplicates', () => {
    expect(parseEnv('# comment\n GCHAT_AUTH_MODE="workspace-addon"\n')).toEqual({ GCHAT_AUTH_MODE: 'workspace-addon' });
    expect(() => parseEnv('X=a\nX=b')).toThrow('Duplicate');
  });
  const index = { queryScope: 'COLLECTION', state: 'READY', fields: [
    { fieldPath: 'taskId', order: 'ASCENDING' }, { fieldPath: 'triggerStatus', order: 'ASCENDING' },
    { fieldPath: '__name__', order: 'ASCENDING' },
  ] };
  it('waits for the exact completion index, not any READY index', () => {
    expect(ready([index])).toBe(true);
    expect(ready([{ ...index, state: 'CREATING' }])).toBe(false);
    expect(ready([{ ...index, fields: index.fields.slice(1) }])).toBe(false);
    expect(ready([{ ...index, queryScope: 'COLLECTION_GROUP' }])).toBe(false);
    expect(ready([])).toBe(false);
  });
});
