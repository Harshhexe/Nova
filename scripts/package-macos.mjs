import { cp, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { packager } from '@electron/packager';

const root = fileURLToPath(new URL('../', import.meta.url));
if (process.platform !== 'darwin') throw new Error('The macOS disk image must be built on macOS.');
const require = createRequire(import.meta.url);
const { version, dependencies } = require('../package.json');
const electronVersion = require('electron/package.json').version;
if (!electronVersion.endsWith('+wvcus')) throw new Error('Install the pinned castLabs Electron runtime with npm ci.');
const arch = process.arch;
const skipVmp = process.env.NOVA_SKIP_VMP === '1';
const evsPython = process.env.NOVA_EVS_PYTHON || 'python3';
const evsHelp = `Install castlabs-evs for the Python used by the packager, for example:
  python3 -m venv ~/.venvs/nova-evs
  source ~/.venvs/nova-evs/bin/activate
  python3 -m pip install castlabs-evs
  python3 -m castlabs_evs.account signup
  python3 -m castlabs_evs.account confirm-signup
  python3 -m castlabs_evs.account reauth
Set NOVA_EVS_PYTHON to that environment's Python if needed.
Use NOVA_SKIP_VMP=1 npm run package:mac for a local UI-only DMG.`;
if (!skipVmp) {
  try {
    execFileSync(evsPython, ['-m', 'castlabs_evs.vmp', '--help'], { stdio: 'ignore' });
  } catch {
    throw new Error('castLabs EVS is not installed or Python is unavailable.\n' + evsHelp);
  }
  try {
    execFileSync(evsPython, ['-m', 'castlabs_evs.account', 'refresh'], {
      stdio: ['ignore', 'ignore', 'inherit'], timeout: 90_000
    });
  } catch {
    throw new Error('castLabs EVS could not refresh its authorization. Complete account setup or reauth in Terminal.\n' + evsHelp);
  }
}
const work = await mkdtemp(join(tmpdir(), 'nova-package-'));
const source = join(work, 'source');
const iconset = join(work, 'NOVA.iconset');
const icon = join(work, 'NOVA.icns');
const output = join(root, 'release');
const dmgPath = join(output, `NOVA-mac-${arch}${skipVmp ? '-ui-only' : ''}.dmg`);
const tempDmg = join(work, 'NOVA.dmg');
function run(cmd, args, cwd = root) {
  return execFileSync(cmd, args, { cwd, stdio: 'inherit' });
}

try {
  await mkdir(source);
  await mkdir(iconset);
  await mkdir(output, { recursive: true });
  await Promise.all([
    ...['desktop', 'desktop-dist', 'dist', 'server', 'package-lock.json'].map(path =>
      cp(join(root, path), join(source, path), { recursive: true })
    ),
    writeFile(join(source, 'package.json'), JSON.stringify({
      name: 'nova-new-tab', productName: 'NOVA', version, type: 'module',
      main: 'desktop/main.mjs', dependencies
    }, null, 2))
  ]);
  run('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], source);
  await rm(join(source, 'package-lock.json'));
  run('swift', [join(root, 'scripts/app-icon.swift'), iconset]);
  run('iconutil', ['-c', 'icns', iconset, '-o', icon]);

  const [bundleDirectory] = await packager({
    dir: source, out: join(work, 'bundles'), name: 'NOVA', appBundleId: 'com.harshhexe.nova',
    appVersion: version.split('-')[0], platform: 'darwin', arch, electronVersion, icon, prune: false,
    // EVS rejects frameworks modified by the packager's embedded ASAR digest.
    asarIntegrityDigest: false,
    download: {
      mirrorOptions: { mirror: 'https://github.com/castlabs/electron-releases/releases/download/' },
      checksums: require('electron/checksums.json')
    },
    protocols: [{ name: 'com.harshhexe.nova.web', schemes: ['http', 'https'] }],
    extendInfo: {
      NOVAReleaseVersion: version,
      NSCameraUsageDescription: 'Allow a website you approve to use your camera.',
      NSMicrophoneUsageDescription: 'Allow a website you approve to use your microphone.',
      NSLocationUsageDescription: 'Allow a website you approve to request your location.'
    }
  });
  const app = join(bundleDirectory, 'NOVA.app');
  if (skipVmp) {
    console.warn('Skipping VMP signing for a local UI-only build.');
  } else {
    try {
      run(evsPython, ['-m', 'castlabs_evs.vmp', 'sign-pkg', bundleDirectory]);
    } catch (error) {
      throw new Error('castLabs EVS signing failed. Check your account authorization and the EVS output above.\n' + evsHelp, { cause: error });
    }
  }
  run('codesign', ['--force', '--deep', '--sign', '-', app]);
  run('codesign', ['--verify', '--deep', '--strict', app]);
  const volume = join(work, 'volume');
  await mkdir(volume);
  await rename(app, join(volume, 'NOVA.app'));
  await symlink('/Applications', join(volume, 'Applications'));
  run('hdiutil', ['create', '-ov', '-volname', 'NOVA', '-srcfolder', volume, '-format', 'UDZO', tempDmg]);
  run('hdiutil', ['verify', tempDmg]);
  await cp(tempDmg, dmgPath, { force: true });
  console.log(`Built ${dmgPath}`);
} finally {
  await rm(work, { recursive: true, force: true, maxRetries: 3 });
}
