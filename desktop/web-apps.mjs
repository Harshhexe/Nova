import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function webAppPage(input) {
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:' || url.username || url.password) return '';
    url.search = '';
    url.hash = '';
    return url.href;
  } catch { return ''; }
}

const escapeXml = value => value.replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]);
const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
export const webAppsDirectory = home => join(home, 'Applications', 'NOVA Web Apps');

export async function readWebApp(profile, id) {
  if (!/^[a-f\d]{24}$/.test(id)) throw Error('Invalid web app ID');
  const descriptor = JSON.parse(await readFile(join(profile, 'nova-web-app.json'), 'utf8'));
  if (descriptor.id !== id || typeof descriptor.name !== 'string' || !webAppPage(descriptor.url)) {
    throw Error('This NOVA web app could not be read');
  }
  return descriptor;
}

export async function installWebApp({ home, browserProfile, executable, entry, url, title, icon }) {
  const page = webAppPage(url);
  if (!page) throw Error('Web apps require an HTTPS page');
  const { origin, hostname } = new URL(page);
  const id = createHash('sha256').update(origin).digest('hex').slice(0, 24);
  const directory = webAppsDirectory(home);
  const profile = join(browserProfile, 'Web Apps', id);
  const name = title?.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').trim().slice(0, 56) || hostname;
  const bundleName = name.replace(/[/:\\]/g, '-').replace(/^\.+/, '').trim() || hostname;
  const path = join(directory, `${bundleName} (${hostname.slice(0, 48)}-${id.slice(0, 6)}).app`);
  await mkdir(profile, { recursive: true, mode: 0o700 });
  await mkdir(directory, { recursive: true });
  const previous = await readWebApp(profile, id).catch(() => null);
  const installedPath = previous?.bundle && join(directory, previous.bundle);
  if (installedPath && previous.bundle.endsWith('.app') && !/[/\\]/.test(previous.bundle) &&
      (await stat(installedPath).catch(() => null))?.isDirectory()) return installedPath;

  const staging = await mkdtemp(join(directory, '.nova-install-'));
  try {
    const contents = join(staging, 'Contents');
    const macOS = join(contents, 'MacOS');
    await mkdir(macOS, { recursive: true });
    let iconEntry = '';
    if (icon) {
      const resources = join(contents, 'Resources');
      await mkdir(resources);
      if (await cp(icon, join(resources, 'NOVA.icns')).then(() => true, () => false)) {
        iconEntry = '<key>CFBundleIconFile</key><string>NOVA.icns</string>';
      }
    }
    await writeFile(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.harshhexe.nova.webapp.${id}</string>
<key>CFBundleName</key><string>${escapeXml(name)}</string>
<key>CFBundleDisplayName</key><string>${escapeXml(name)}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleExecutable</key><string>launch</string>
<key>CFBundleVersion</key><string>1</string>
${iconEntry}
</dict></plist>
`);
    const args = [executable, ...(entry ? [entry] : []), '--user-data-dir=' + profile, '--nova-web-app=' + id];
    await writeFile(join(macOS, 'launch'), '#!/bin/sh\nexec ' + args.map(shellQuote).join(' ') + '\n', { mode: 0o755 });
    await writeFile(join(profile, 'nova-web-app.json'), JSON.stringify({
      id, name, url: page, bundle: path.slice(directory.length + 1)
    }), { mode: 0o600 });
    await rename(staging, path);
    return path;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
