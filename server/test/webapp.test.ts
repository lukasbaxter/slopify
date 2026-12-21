import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { testServer } from './helpers.ts';

test('the server hands out the web app: its files, and its page for the addresses the app owns', async () => {
  const web = fs.mkdtempSync(path.join(os.tmpdir(), 'slopify-web-'));
  fs.mkdirSync(path.join(web, 'assets'));
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><div id="root"></div>');
  fs.writeFileSync(path.join(web, 'assets', 'index-abc123.js'), 'console.log(1)');
  fs.writeFileSync(path.join(web, 'favicon.svg'), '<svg/>');
  fs.writeFileSync(path.join(web, '..', 'secret.txt'), 'no');
  const s = await testServer({ webDir: web });
  const get = (url: string) => s.app.inject({ method: 'GET', url });

  const page = await get('/');
  assert.deepEqual([page.statusCode, page.headers['content-type'], page.headers['cache-control']], [200, 'text/html; charset=utf-8', 'no-cache']);
  // A page of the app, at an address only the app knows: the same page.
  for (const url of ['/album/abc', '/search?q=x', '/playlist/1/']) assert.equal((await get(url)).body, page.body, url);

  const script = await get('/assets/index-abc123.js');
  assert.deepEqual([script.statusCode, script.headers['content-type'], script.headers['cache-control']], [200, 'text/javascript; charset=utf-8', 'public, max-age=31536000, immutable']);
  assert.equal((await get('/favicon.svg')).headers['content-type'], 'image/svg+xml');

  // A file that is not there is 404, not the page; the API keeps its own answers; nothing outside the build is reached.
  assert.equal((await get('/assets/gone.js')).statusCode, 404);
  assert.deepEqual([(await get('/api/v1/nope')).statusCode, (await get('/api/v1/nope')).json().error], [404, 'not_found']);
  assert.equal((await get('/api/v1/health')).json().ok, true);
  for (const url of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt']) assert.notEqual((await get(url)).body, 'no', url);
  assert.equal((await s.app.inject({ method: 'POST', url: '/album/abc' })).statusCode, 404);
});

test('with no web app built, the server is the API only', async () => {
  const s = await testServer();
  assert.equal((await s.app.inject({ method: 'GET', url: '/' })).statusCode, 404);
});
