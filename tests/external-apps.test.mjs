import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExternalAppLauncher, externalAppUrl } from '../desktop/external-apps.mjs';

const site = 'https://example.com';
const link = 'zoommtg://zoom.us/join?confno=1234';
const handler = { name: 'Zoom Workplace', path: '/Applications/zoom.us.app' };

test('validates supported app links and rejects local, unsupported, or malformed URLs', () => {
  for (const url of [link, 'whatsapp://', 'mailto:person@example.com', 'spotify:track:example']) {
    assert.equal(externalAppUrl(url), url);
  }
  for (const url of [
    'file:///Applications/NOVA.app', 'javascript:alert(1)', 'https://example.com',
    'shell:open', 'zoommtg://username:password@zoom.us', 'tel:%0a123',
    'zoommtg://zoom.us/\njoin', 'zoommtg://' + 'x'.repeat(2048)
  ]) assert.equal(externalAppUrl(url), '');
});

test('opens only after consent and after confirming the installed handler', async () => {
  const opened = [];
  let resolutionCount = 0;
  let consent = false;
  const launch = createExternalAppLauncher({
    resolveApp: async () => { resolutionCount++; return handler; },
    confirmOpen: async details => {
      assert.deepEqual(details, { name: handler.name, origin: site, scheme: 'zoommtg:' });
      return consent;
    },
    open: async url => opened.push(url),
    report: assert.fail
  });
  await launch(link, site, () => true);
  assert.deepEqual(opened, []);
  consent = true;
  await launch(link, site, () => true);
  assert.equal(resolutionCount, 3);
  assert.deepEqual(opened, [link]);
});

test('suppresses duplicate prompts and discards consent after a tab changes', async () => {
  let current = true;
  let approve;
  let signalPrompt;
  let prompts = 0;
  const confirmation = new Promise(resolve => { approve = resolve; });
  const promptShown = new Promise(resolve => { signalPrompt = resolve; });
  const launch = createExternalAppLauncher({
    resolveApp: async () => handler,
    confirmOpen: () => { prompts++; signalPrompt(); return confirmation; },
    open: assert.fail,
    report: assert.fail
  });
  const first = launch(link, site, () => current);
  await promptShown;
  await launch(link, site, () => current);
  current = false;
  approve(true);
  await first;
  assert.equal(prompts, 1);
});

test('reports missing or changed handlers without opening anything', async () => {
  const reports = [];
  const results = [null, handler, { ...handler, path: '/Applications/Other.app' }];
  const launch = createExternalAppLauncher({
    resolveApp: async () => results.shift(),
    confirmOpen: async () => true,
    open: assert.fail,
    report: async message => reports.push(message)
  });
  await launch(link, site, () => true);
  await launch(link, site, () => true);
  assert.deepEqual(reports, ['No app available for this link', 'The app for this link changed']);
});
