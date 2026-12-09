export const translationLanguages = [
  ['en', 'English'], ['hi', 'Hindi'], ['es', 'Spanish'], ['fr', 'French'],
  ['de', 'German'], ['ar', 'Arabic'], ['ja', 'Japanese'], ['ko', 'Korean'],
  ['pt', 'Portuguese'], ['zh', 'Chinese']
];

export function hostedTranslationUrl(input, targetLanguage, includeQuery = false) {
  if (!translationLanguages.some(([code]) => code === targetLanguage)) return '';
  let page;
  try { page = new URL(input); } catch { return ''; }
  if (!['http:', 'https:'].includes(page.protocol) || page.username || page.password ||
      !page.hostname.includes('.') || /^[\d.]+$/.test(page.hostname) ||
      /\.(?:local|localhost|internal|invalid|test)\.?$/i.test(page.hostname)) return '';
  if (!includeQuery) page.search = '';
  page.hash = '';
  const destination = new URL('https://translate.google.com/translate');
  destination.search = new URLSearchParams({ sl: 'auto', tl: targetLanguage === 'zh' ? 'zh-CN' : targetLanguage, u: page.href });
  return destination.href;
}

async function updateDocumentTranslation(targetLanguage) {
  globalThis.novaPageTranslation?.controller.abort();
  for (const [node, original, translated] of globalThis.novaPageTranslation?.changes ?? []) {
    if (node.nodeValue === translated) node.nodeValue = original;
  }
  const operation = { changes: [], controller: new AbortController() };
  globalThis.novaPageTranslation = operation;
  if (!targetLanguage) return 'restored';
  if (typeof Translator === 'undefined') return 'unavailable';

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const text = [];
  let characters = 0;
  for (let node; (node = walker.nextNode());) {
    const original = node.nodeValue;
    const value = original.trim();
    const parent = node.parentElement;
    if (!value || !/[\p{L}\p{N}]/u.test(value) || value.length > 4000 ||
        parent.isContentEditable || parent.closest('script,style,noscript,code,pre,input,textarea,svg,[translate="no"],[hidden],[aria-hidden="true"]')) continue;
    if (text.length >= 1200 || characters + value.length > 60_000) break;
    text.push([node, original, value]);
    characters += value.length;
  }
  if (!text.length) return 'empty';
  const signal = operation.controller.signal;
  const abort = Symbol();
  let timedOut = false;
  let timer;
  const stopped = new Promise(resolve => signal.addEventListener('abort', () => resolve(abort), { once: true }));
  const bounded = async (promise, milliseconds) => {
    timer = setTimeout(() => {
      timedOut = true;
      operation.controller.abort();
    }, milliseconds);
    try {
      const result = await Promise.race([promise, stopped]);
      if (result === abort) throw new Error('Translation stopped');
      return result;
    } finally {
      clearTimeout(timer);
    }
  };
  let detector;
  let translator;
  try {
    let sourceLanguage = document.documentElement.lang.trim().split('-')[0].toLowerCase();
    if (!sourceLanguage && typeof LanguageDetector !== 'undefined') {
      detector = await bounded(LanguageDetector.create({ signal }), 5000);
      const sample = text.map(([, , value]) => value).join(' ').slice(0, 3000);
      const [best] = await bounded(detector.detect(sample, { signal }), 5000);
      if (best?.detectedLanguage !== 'und') sourceLanguage = best?.detectedLanguage;
    }
    if (!sourceLanguage) return 'unavailable';
    if (sourceLanguage === targetLanguage) return 'same';
    if (await bounded(Translator.availability({ sourceLanguage, targetLanguage }), 4000) === 'unavailable') return 'unavailable';
    translator = await bounded(Translator.create({ sourceLanguage, targetLanguage, signal }), 30_000);
    const translated = new Map();
    for (const [node, original, value] of text) {
      if (signal.aborted) return 'cancelled';
      if (!translated.has(value)) translated.set(value, await bounded(translator.translate(value, { signal }), 8000));
      if (node.isConnected && node.nodeValue === original) {
        const replacement = original.replace(value, () => translated.get(value));
        node.nodeValue = replacement;
        operation.changes.push([node, original, replacement]);
      }
    }
    return 'translated';
  } catch {
    if (signal.aborted && !timedOut) return 'cancelled';
    for (const [node, original, translated] of operation.changes) {
      if (node.nodeValue === translated) node.nodeValue = original;
    }
    operation.changes.length = 0;
    return 'unavailable';
  } finally {
    translator?.destroy();
    detector?.destroy();
  }
}

export function translateDocument(contents, language) {
  return contents.executeJavaScriptInIsolatedWorld(1001, [{
    code: `(${updateDocumentTranslation.toString()})(${JSON.stringify(language)})`
  }], true);
}
