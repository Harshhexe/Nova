import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import cbor from 'cbor';
import { getDomain } from 'tldts';

const sha256 = input => createHash('sha256').update(input).digest();
const encode = bytes => bytes.toString('base64url');

export function passkeyScope(address, requestedRpId) {
  const url = URL.parse(address);
  if (!url || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && url.hostname === 'localhost'))) return null;
  if (requestedRpId !== undefined && typeof requestedRpId !== 'string') return null;
  const rpId = requestedRpId === undefined ? url.hostname : requestedRpId.toLowerCase();
  if (rpId === 'localhost' && url.hostname === rpId) return { rpId, origin: url.origin };
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(rpId) || !getDomain(rpId, { allowPrivateDomains: true })) return null;
  if (url.hostname !== rpId && !url.hostname.endsWith('.' + rpId)) return null;
  return { rpId, origin: url.origin };
}

export function newPasskey(scope, user) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    ...scope,
    credentialId: encode(randomBytes(32)),
    userId: user.id,
    userName: user.name,
    userDisplayName: user.displayName,
    publicKey: publicKey.export({ format: 'jwk' }),
    privateKey: privateKey.export({ format: 'jwk' }),
    signCount: 0,
    createdAt: Date.now()
  };
}

function clientData(type, challenge, origin) {
  return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
}

function authData(credential, verified, attested = false) {
  const data = Buffer.alloc(37);
  sha256(credential.rpId).copy(data);
  // UP, UV when verified, AT for registration. Device-bound credentials keep BE and BS clear.
  data[32] = 0x01 | (verified ? 0x04 : 0) | (attested ? 0x40 : 0);
  data.writeUInt32BE(credential.signCount, 33);
  return data;
}

export function passkeyAttestation(credential, challenge, origin, verified) {
  const { x, y } = credential.publicKey;
  const cose = cbor.encode(new Map([
    [1, 2], [3, -7], [-1, 1],
    [-2, Buffer.from(x, 'base64url')], [-3, Buffer.from(y, 'base64url')]
  ]));
  const id = Buffer.from(credential.credentialId, 'base64url');
  const attested = Buffer.alloc(18); // Zero AAGUID for none attestation.
  attested.writeUInt16BE(id.length, 16);
  const authenticatorData = Buffer.concat([authData(credential, verified, true), attested, id, cose]);
  const attestationObject = cbor.encode({ fmt: 'none', attStmt: {}, authData: authenticatorData });
  const publicKey = createPublicKey({ key: credential.publicKey, format: 'jwk' }).export({ format: 'der', type: 'spki' });
  return {
    id: credential.credentialId, clientDataJSON: encode(clientData('webauthn.create', challenge, origin)),
    attestationObject: encode(attestationObject), authenticatorData: encode(authenticatorData), publicKey: encode(publicKey)
  };
}

export function passkeyAssertion(credential, challenge, origin, verified) {
  const client = clientData('webauthn.get', challenge, origin);
  const authenticatorData = authData(credential, verified);
  const signature = sign('sha256', Buffer.concat([authenticatorData, sha256(client)]), {
    key: credential.privateKey, format: 'jwk', dsaEncoding: 'der'
  });
  return {
    id: credential.credentialId, clientDataJSON: encode(client), authenticatorData: encode(authenticatorData),
    signature: encode(signature), userHandle: credential.userId
  };
}

export async function passkeyStorageAvailable(storage) {
  return await storage.isAsyncEncryptionAvailable() &&
    !(process.platform === 'linux' && storage.getSelectedStorageBackend() === 'basic_text');
}

export function passkeyVault(path, storage) {
  let queue = Promise.resolve();

  async function read() {
    try {
      const { result } = await storage.decryptStringAsync(await readFile(path));
      return JSON.parse(result);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  function change(update, active) {
    const operation = queue.then(async () => {
      if (!await passkeyStorageAvailable(storage)) {
        throw new Error('Secure OS storage is unavailable.');
      }
      const entries = await read();
      const result = update(entries);
      if (result === undefined) return;
      const encrypted = await storage.encryptStringAsync(JSON.stringify(entries));
      active();
      await writeFile(path + '.tmp', encrypted, { mode: 0o600 });
      active();
      await rename(path + '.tmp', path);
      return result;
    });
    queue = operation.catch(() => {});
    return operation;
  }

  return {
    async accounts(rpId, ids) {
      await queue;
      return (await read()).filter(entry => entry.rpId === rpId && (!ids.length || ids.includes(entry.credentialId)))
        .map(({ credentialId, userName, userDisplayName }) => ({ credentialId, userName, userDisplayName }));
    },
    register(scope, user, excluded, challenge, verified, active) {
      return change(entries => {
        active();
        if (entries.some(entry => entry.rpId === scope.rpId && excluded.includes(entry.credentialId))) {
          throw new DOMException('A passkey already exists for this request.', 'InvalidStateError');
        }
        const credential = newPasskey(scope, user);
        entries.push(credential);
        return passkeyAttestation(credential, challenge, scope.origin, verified);
      }, active);
    },
    assert(scope, id, challenge, verified, active) {
      return change(entries => {
        active();
        const entry = entries.find(item => item.rpId === scope.rpId && item.credentialId === id);
        if (!entry) return;
        if (entry.signCount === 0xffffffff) throw new Error('This passkey must be replaced.');
        entry.signCount++;
        return passkeyAssertion(entry, challenge, scope.origin, verified);
      }, active);
    }
  };
}
