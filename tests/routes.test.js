import test from 'node:test';
import assert from 'node:assert/strict';
import { route } from '../src/routes.js';

test('health route is public', async () => {
  const response = await route({
    method: 'GET',
    url: new URL('http://localhost/internal/health'),
    headers: {},
    body: '',
  });

  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
});

test('protected routes reject missing internal token', async () => {
  process.env.INTERNAL_API_TOKEN = 'test-internal-token';
  const responsePromise = route({
    method: 'GET',
    url: new URL('http://localhost/v1/dashboard/overview?range=7d'),
    headers: {},
    body: '',
  });

  await assert.rejects(responsePromise, /Unauthorized/);
});
