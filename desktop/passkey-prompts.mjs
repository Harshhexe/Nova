import { dialog, ipcMain, safeStorage, systemPreferences } from 'electron';
import { passkeyScope, passkeyStorageAvailable, passkeyVault } from './passkeys.mjs';

const FALLBACK = { fallback: true };
const bytes = (text, max) => typeof text === 'string' && text.length <= Math.ceil(max * 4 / 3) &&
  /^[A-Za-z0-9_-]+$/.test(text) && Buffer.from(text, 'base64url').toString('base64url') === text;
const label = text => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim().slice(0, 100);
const hasTouchID = () => process.platform === 'darwin' && systemPreferences.canPromptTouchID();

export function installPasskeyPrompts({ session, preload, path, getWindow, isActive }) {
  const vault = passkeyVault(path, safeStorage);
  let pending;
  session.registerPreloadScript({ type: 'frame', filePath: preload });

  function context(event) {
    const { sender, senderFrame } = event;
    if (sender.isDestroyed() || sender.session !== session || !senderFrame ||
        senderFrame.detached || senderFrame !== sender.mainFrame) return;
    const scope = passkeyScope(senderFrame.url);
    if (scope?.origin === senderFrame.origin) return scope;
  }

  ipcMain.handle('nova:passkey-available', async event =>
    Boolean(context(event) && hasTouchID() && await passkeyStorageAvailable(safeStorage)));

  ipcMain.on('nova:passkey-cancel', (event, id) => {
    if (pending?.id === id && pending.frame === event.senderFrame) pending.controller.abort();
  });

  ipcMain.handle('nova:passkey', async (event, request) => {
    const { sender, senderFrame } = event;
    const origin = context(event);
    if (!origin || !request || !['create', 'get'].includes(request.operation)) return FALLBACK;
    const scope = passkeyScope(origin.origin, request.rpId);
    if (!scope) return { error: 'SecurityError' };

    const { operation, id, challenge, user, ids, verification } = request;
    if (!bytes(challenge, 1024) || !Array.isArray(ids) || ids.length > 64 ||
        !ids.every(value => bytes(value, 1024)) || typeof id !== 'string' || id.length > 64 ||
        !['required', 'preferred', 'discouraged'].includes(verification)) return FALLBACK;
    const create = operation === 'create';
    if (create && (!bytes(user?.id, 64) || typeof user.name !== 'string' ||
        typeof user.displayName !== 'string' || user.name.length > 512 || user.displayName.length > 512)) return FALLBACK;
    const owner = getWindow();
    if (pending || !owner?.isFocused() || !isActive(sender)) return { error: 'NotAllowedError' };
    const controller = new AbortController();
    pending = { id, frame: senderFrame, controller };
    const timeout = Number.isFinite(request.timeout) ? Math.min(120_000, Math.max(5_000, request.timeout)) : 120_000;
    const timer = setTimeout(() => controller.abort(), timeout);
    const navigate = details => {
      if (details.isMainFrame && !details.isInPlace) controller.abort();
    };
    const abort = () => controller.abort();
    sender.on('did-start-navigation', navigate);
    sender.once('destroyed', abort);

    function active() {
      if (controller.signal.aborted || senderFrame.detached || !isActive(sender) ||
          context(event)?.origin !== scope.origin) {
        throw new DOMException('The passkey request is no longer active.', 'NotAllowedError');
      }
    }
    const confirm = options => dialog.showMessageBox(owner, {
      type: 'question', title: 'NOVA Passkeys', noLink: true, signal: controller.signal, ...options
    });
    try {
      if (!await passkeyStorageAvailable(safeStorage) || (verification === 'required' && !hasTouchID())) return FALLBACK;
      const accounts = create ? [] : await vault.accounts(scope.rpId, ids);
      active();
      if (!create && !accounts.length) return FALLBACK;
      const nativeButton = 'Use another authenticator';
      let credentialId;
      if (create) {
        const { response } = await confirm({
          message: 'Create a passkey in NOVA?',
          detail: `Website: ${scope.origin}\nAccount: ${label(user.name)}`,
          buttons: ['Create passkey', nativeButton, 'Cancel'], defaultId: 0, cancelId: 2
        });
        active();
        if (response === 1) return FALLBACK;
        if (response !== 0) return { error: 'NotAllowedError' };
      } else {
        for (let offset = 0; ;) {
          const page = accounts.slice(offset, offset + 4);
          const hasMore = accounts.length > 4;
          const buttons = page.map(account => label(account.userName) || label(account.userDisplayName) || 'Saved passkey');
          if (hasMore) buttons.push('Other saved accounts');
          buttons.push(nativeButton, 'Cancel');
          const { response } = await confirm({
            message: 'Choose a passkey for this website',
            detail: scope.origin, buttons, defaultId: 0, cancelId: buttons.length - 1
          });
          active();
          if (response === buttons.length - 2) return FALLBACK;
          if (response === buttons.length - 1) return { error: 'NotAllowedError' };
          if (response < page.length) {
            credentialId = page[response].credentialId;
            break;
          }
          offset = offset + 4 < accounts.length ? offset + 4 : 0;
        }
      }
      let verified = false;
      if (verification !== 'discouraged' && hasTouchID()) {
        await systemPreferences.promptTouchID(`use a NOVA passkey for ${scope.rpId}`);
        verified = true;
      } else if (verification === 'required') {
        return FALLBACK;
      }
      active();
      const extensions = create && request.credProps === true ? { credProps: { rk: true } } : {};
      const credential = create
        ? await vault.register(scope, user, ids, challenge, verified, active)
        : await vault.assert(scope, credentialId, challenge, verified, active);
      active();
      return credential ? { credential, extensions } : FALLBACK;
    } catch (error) {
      if (error.name === 'InvalidStateError') return { error: error.name };
      return { error: 'NotAllowedError' };
    } finally {
      clearTimeout(timer);
      if (!sender.isDestroyed()) {
        sender.removeListener('did-start-navigation', navigate);
        sender.removeListener('destroyed', abort);
      }
      pending = undefined;
    }
  });
}
