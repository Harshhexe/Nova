const appSchemes = new Set([
  'discord:', 'facetime:', 'facetime-audio:', 'figma:', 'itms-apps:',
  'macappstore:', 'mailto:', 'maps:', 'msteams:', 'notion:', 'sgnl:',
  'slack:', 'sms:', 'spotify:', 'tel:', 'tg:', 'whatsapp:', 'zoommtg:', 'zoomus:'
]);

export function externalAppUrl(input) {
  if (typeof input !== 'string' || input.length > 2048 ||
      /[\x00-\x20\x7f]|%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(input)) return '';
  try {
    const url = new URL(input);
    if (appSchemes.has(url.protocol) && !url.username && !url.password) return url.href;
  } catch {}
  return '';
}

export function createExternalAppLauncher({ resolveApp, confirmOpen, open, report }) {
  let pending = false;
  return async (destination, origin, isCurrent) => {
    const url = externalAppUrl(destination);
    if (!url || !origin || pending || !isCurrent()) return;
    pending = true;
    try {
      const handler = await resolveApp(url).catch(() => null);
      if (!isCurrent()) return;
      const scheme = new URL(url).protocol;
      const name = handler?.name?.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').trim().slice(0, 100);
      if (!name || !handler.path) {
        await report('No app available for this link', `Your system did not find an app registered for ${scheme} links.`);
        return;
      }
      if (!await confirmOpen({ name, origin, scheme }) || !isCurrent()) return;
      const currentHandler = await resolveApp(url).catch(() => null);
      if (!isCurrent()) return;
      if (currentHandler?.path !== handler.path) {
        await report('The app for this link changed', 'Try opening the link again.');
        return;
      }
      await open(url);
    } catch {
      if (isCurrent()) await report('Couldn’t open the app', 'Try opening the link again.');
    } finally {
      pending = false;
    }
  };
}
