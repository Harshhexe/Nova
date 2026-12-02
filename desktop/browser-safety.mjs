import { readFile, rename, stat, writeFile } from 'node:fs/promises';

const phishingFeed = 'https://raw.githubusercontent.com/phishdestroy/destroylist/main/rootlist/formats/primary_active/hosts.txt';
const refreshInterval = 6 * 60 * 60_000;
const maxFeedBytes = 12 * 1024 * 1024;
const executableExtensions = /\.(?:app|bat|cmd|com|dmg|exe|hta|iso|jar|js|jse|lnk|msi|msix|pkg|ps1|reg|scpt|scr|sh|vbe|vbs|wsf)$/i;

export function riskyDownload(filename, mimeType) {
  return executableExtensions.test(filename.trim().replace(/[. ]+$/, '')) ||
    /^(?:application\/(?:x-msdownload|x-dosexec|x-msi|x-executable|x-apple-diskimage|vnd\.apple\.installer\+xml))(?:;|$)/i.test(mimeType);
}

export function parsePhishingHosts(text) {
  const hosts = new Set();
  for (const line of text.split(/\r?\n/)) {
    const host = /^(?:0\.0\.0\.0|127\.0\.0\.1)\s+([a-z\d.-]+)(?:\s|$)/i.exec(line)?.[1].toLowerCase();
    if (host?.includes('.') && /[a-z]/.test(host)) hosts.add(host.replace(/\.$/, ''));
  }
  return hosts;
}

export function navigationWarning(input, { httpsOnly, blockPhishing }, hosts) {
  let url;
  try { url = new URL(input); } catch { return ''; }
  if (!['http:', 'https:'].includes(url.protocol)) return '';
  const hostname = url.hostname.replace(/\.$/, '');
  if (blockPhishing && (hosts.has(hostname) ||
      (hostname.startsWith('www.') && hosts.has(hostname.slice(4))))) return 'phishing';
  if (httpsOnly && url.protocol === 'http:' &&
      !['localhost', '127.0.0.1', '[::1]'].includes(hostname)) return 'http';
  return '';
}

export const safetyMessages = {
  phishing: 'NOVA blocked this domain because it is on the PhishDestroy phishing and scam list.',
  http: 'HTTPS-only mode blocked this unencrypted connection.'
};

export async function createBrowserSafety(cachePath, preferences, onChange = () => {}) {
  let hosts = new Set();
  let updatedAt = 0;
  let refreshing;
  try {
    const cached = await stat(cachePath);
    if (cached.size <= maxFeedBytes) {
      hosts = parsePhishingHosts(await readFile(cachePath, 'utf8'));
      if (hosts.size) updatedAt = cached.mtimeMs;
    }
  } catch {}

  function refresh() {
    if (!preferences.blockPhishing || Date.now() - updatedAt < refreshInterval || refreshing) return;
    refreshing = (async () => {
      const response = await fetch(phishingFeed, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok || !response.body) return;
      let bytes = 0;
      const chunks = [];
      for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > maxFeedBytes) return;
        chunks.push(chunk);
      }
      const text = Buffer.concat(chunks).toString('utf8');
      const next = parsePhishingHosts(text);
      if (next.size < 1000) return;
      hosts = next;
      updatedAt = Date.now();
      onChange();
      const temporary = cachePath + '.' + process.pid + '.tmp';
      await writeFile(temporary, text, { mode: 0o600 });
      await rename(temporary, cachePath);
    })().catch(() => {}).finally(() => { refreshing = undefined; });
  }
  refresh();
  setInterval(refresh, refreshInterval).unref();
  return {
    refresh,
    status: () => !preferences.blockPhishing ? 'off' : hosts.size ? Date.now() - updatedAt < 24 * 60 * 60_000 ? 'ready' : 'cached' : 'waiting',
    warning: url => navigationWarning(url, preferences, hosts)
  };
}
