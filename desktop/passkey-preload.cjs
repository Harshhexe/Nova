const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame && globalThis.isSecureContext &&
    (location.protocol === 'https:' || (location.protocol === 'http:' && location.hostname === 'localhost'))) {
  contextBridge.exposeInMainWorld('__novaPasskeys', {
    request: options => {
      const feature = options?.operation === 'create' ? 'publickey-credentials-create' : 'publickey-credentials-get';
      if (!document.hasFocus()) return { fallback: true };
      if (document.featurePolicy?.features().includes(feature) && !document.featurePolicy.allowsFeature(feature)) {
        return { error: 'NotAllowedError' };
      }
      return ipcRenderer.invoke('nova:passkey', options);
    },
    cancel: id => ipcRenderer.send('nova:passkey-cancel', id),
    available: () => ipcRenderer.invoke('nova:passkey-available')
  });
  contextBridge.executeInMainWorld({ func: () => {
    const bridge = window.__novaPasskeys;
    const container = navigator.credentials;
    const PublicKey = window.PublicKeyCredential;
    if (!container || !PublicKey) return;
    const nativeAvailable = PublicKey.isUserVerifyingPlatformAuthenticatorAvailable.bind(PublicKey);
    PublicKey.isUserVerifyingPlatformAuthenticatorAvailable = async function () {
      if (await bridge.available().catch(() => false)) return true;
      return nativeAvailable();
    };

    const encode = source => {
      const view = ArrayBuffer.isView(source)
        ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
        : new Uint8Array(source);
      return view.length <= 1024 ? view.toBase64({ alphabet: 'base64url', omitPadding: true }) : '';
    };
    const decode = value => Uint8Array.fromBase64(value, { alphabet: 'base64url' }).buffer;
    function withPrototype(type, fields) {
      return Object.create(type.prototype, Object.fromEntries(Object.entries(fields).map(([name, value]) =>
        [name, { value, enumerable: true, configurable: true }])));
    }
    function credentialFrom(result, create) {
      const value = result.credential;
      const common = { clientDataJSON: decode(value.clientDataJSON) };
      const response = create
        ? withPrototype(AuthenticatorAttestationResponse, {
          ...common,
          attestationObject: decode(value.attestationObject),
          getAuthenticatorData: () => decode(value.authenticatorData),
          getPublicKey: () => decode(value.publicKey),
          getPublicKeyAlgorithm: () => -7,
          getTransports: () => ['internal']
        })
        : withPrototype(AuthenticatorAssertionResponse, {
          ...common, authenticatorData: decode(value.authenticatorData),
          signature: decode(value.signature), userHandle: decode(value.userHandle)
        });
      return withPrototype(PublicKey, {
        id: value.id, rawId: decode(value.id), type: 'public-key', authenticatorAttachment: 'platform', response,
        getClientExtensionResults: () => result.extensions,
        toJSON: () => ({
          id: value.id, rawId: value.id, type: 'public-key', authenticatorAttachment: 'platform',
          clientExtensionResults: result.extensions,
          response: create ? {
            clientDataJSON: value.clientDataJSON, attestationObject: value.attestationObject,
            authenticatorData: value.authenticatorData, publicKey: value.publicKey, publicKeyAlgorithm: -7,
            transports: ['internal']
          } : {
            clientDataJSON: value.clientDataJSON, authenticatorData: value.authenticatorData,
            signature: value.signature, userHandle: value.userHandle
          }
        })
      });
    }
    for (const operation of ['create', 'get']) {
      const native = container[operation];
      Object.defineProperty(container, operation, { configurable: true, writable: true, async value(options) {
        const nativeCall = () => native.call(this, options);
        const publicKey = options?.publicKey;
        if (this !== container || !publicKey || options.mediation === 'conditional') return nativeCall();
        const create = operation === 'create';
        const selection = publicKey.authenticatorSelection;
        const extensions = publicKey.extensions;
        if (publicKey.hints?.[0] === 'security-key' || publicKey.hints?.[0] === 'hybrid' ||
            selection?.authenticatorAttachment === 'cross-platform' ||
            extensions?.payment || extensions?.prf || extensions?.largeBlob || extensions?.appid || extensions?.appidExclude ||
            (create && !publicKey.pubKeyCredParams?.some(item => item.type === 'public-key' && item.alg === -7))) {
          return nativeCall();
        }
        const signal = options.signal;
        signal?.throwIfAborted();
        const descriptors = create ? publicKey.excludeCredentials : publicKey.allowCredentials;
        const id = crypto.randomUUID();
        const request = {
          id, operation, challenge: encode(publicKey.challenge),
          rpId: create ? publicKey.rp?.id : publicKey.rpId,
          ids: Array.from(descriptors ?? []).filter(item => item.type === 'public-key').map(item => encode(item.id)),
          verification: (create ? selection?.userVerification : publicKey.userVerification) ?? 'preferred',
          timeout: publicKey.timeout, credProps: extensions?.credProps === true,
          user: create ? {
            id: encode(publicKey.user?.id), name: publicKey.user?.name, displayName: publicKey.user?.displayName
          } : undefined
        };
        if (!create && descriptors?.length && !request.ids.length) return nativeCall();
        if (!document.hasFocus()) return nativeCall();
        const cancel = () => bridge.cancel(id);
        signal?.addEventListener('abort', cancel, { once: true });
        try {
          const result = await bridge.request(request);
          signal?.throwIfAborted();
          if (result.fallback) return nativeCall();
          if (result.error) throw new DOMException('NOVA could not complete the passkey request.', result.error);
          return credentialFrom(result, create);
        } finally {
          signal?.removeEventListener('abort', cancel);
        }
      } });
    }
  } });
}
