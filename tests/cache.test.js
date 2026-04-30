import test from 'node:test';
import assert from 'node:assert/strict';
import { hashParams, buildCacheIdentity } from '../src/cache.js';

test('hashParams is stable regardless of object key order', () => {
  assert.equal(
    hashParams({ b: 2, a: { d: 4, c: 3 } }),
    hashParams({ a: { c: 3, d: 4 }, b: 2 })
  );
});

test('buildCacheIdentity uses the shared MVP model version', () => {
  const identity = buildCacheIdentity({
    portalScope: 'employee',
    moduleKey: 'overview',
    siteId: 'site-id',
    rangeKey: '7d',
    params: { portalScope: 'employee' },
  });

  assert.equal(identity.portalScope, 'employee');
  assert.equal(identity.moduleKey, 'overview');
  assert.equal(identity.rangeKey, '7d');
  assert.equal(identity.modelVersion, 'gpto.dashboard.insights.mvp.v1');
  assert.equal(typeof identity.paramsHash, 'string');
});
