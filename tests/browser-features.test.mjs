import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { navigationWarning, parsePhishingHosts, riskyDownload } from '../desktop/browser-safety.mjs';
import { hostedTranslationUrl } from '../desktop/page-translation.mjs';
import { installWebApp, readWebApp, webAppPage } from '../desktop/web-apps.mjs';

test('phishing and HTTPS policies handle public sites, local development, and overrides', () => {
  const hosts = parsePhishingHosts('# feed\r\n0.0.0.0 bad.example\n127.0.0.1 bad.example\n0.0.0.0 127.0.0.1\n');
  assert.deepEqual([...hosts], ['bad.example']);
  const settings = { httpsOnly: true, blockPhishing: true };
  assert.equal(navigationWarning('http://www.bad.example./', settings, hosts), 'phishing');
  assert.equal(navigationWarning('https://bad.example/path', settings, hosts), 'phishing');
  assert.equal(navigationWarning('http://normal.example', settings, hosts), 'http');
  assert.equal(navigationWarning('http://[::1]:3000', settings, hosts), '');
  assert.equal(navigationWarning('https://normal.example', settings, hosts), '');
  assert.equal(navigationWarning('https://bad.example', { ...settings, blockPhishing: false }, hosts), '');
});

test('download risk catches installer MIME types and misleading file names', () => {
  assert.equal(riskyDownload('invoice.pdf.EXE ', 'application/octet-stream'), true);
  assert.equal(riskyDownload('download', 'application/x-apple-diskimage'), true);
  assert.equal(riskyDownload('notes.pdf', 'application/pdf'), false);
});

test('hosted translation strips queries and fragments and rejects private addresses or credentials', () => {
  const result = new URL(hostedTranslationUrl('https://example.com/article?session=private#secret', 'hi'));
  assert.equal(result.origin, 'https://translate.google.com');
  assert.equal(result.searchParams.get('u'), 'https://example.com/article');
  assert.equal(result.searchParams.get('tl'), 'hi');
  const withQuery = new URL(hostedTranslationUrl('https://example.com/article?id=42#fragment', 'hi', true));
  assert.equal(withQuery.searchParams.get('u'), 'https://example.com/article?id=42');
  assert.equal(hostedTranslationUrl('https://docs.internal/content', 'en'), '');
  assert.equal(hostedTranslationUrl('https://user:pass@example.com', 'en'), '');
  assert.equal(hostedTranslationUrl('http://127.0.0.1:3030', 'en'), '');
  assert.equal(hostedTranslationUrl('https://example.com', 'unsupported'), '');
});

test('web apps create one bundle per HTTPS origin and persist a clean launch URL', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nova-web-app-test-'));
  try {
    const url = 'https://example.com/app?token=secret#fragment';
    assert.equal(webAppPage('http://example.com'), '');
    assert.equal(webAppPage('https://user:pass@example.com'), '');
    const options = { home, browserProfile: home, executable: "/Test/NOVA's App", title: 'A & B', url };
    const bundle = await installWebApp(options);
    assert.equal(await installWebApp({ ...options, title: 'Renamed' }), bundle);
    const script = await readFile(join(bundle, 'Contents/MacOS/launch'), 'utf8');
    assert.ok(script.includes("NOVA'\\''s App"));
    assert.ok(!script.includes('token=secret'));
    const id = /--nova-web-app=([a-f\d]+)/.exec(script)[1];
    const descriptor = await readWebApp(join(home, 'Web Apps', id), id);
    assert.equal(descriptor.url, 'https://example.com/app');
    assert.match(await readFile(join(bundle, 'Contents/Info.plist'), 'utf8'), /A &amp; B/);
  } finally {
    await rm(home, { recursive: true });
  }
});
