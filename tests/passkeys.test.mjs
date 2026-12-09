import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import cbor from 'cbor';
import { newPasskey, passkeyAssertion, passkeyAttestation, passkeyScope, passkeyVault } from '../desktop/passkeys.mjs';

const scope = { rpId: 'example.com', origin: 'https://login.example.com' };
const challenge = Buffer.from('a server challenge').toString('base64url');
const user = { id: 'dXNlcg', name: 'alice', displayName: 'Alice' };
const fromWire = value => Buffer.from(value, 'base64url');
const sha256 = input => createHash('sha256').update(input).digest();

test('RP IDs respect scheme, hostname boundaries, and the public and private suffix lists', () => {
  assert.deepEqual(passkeyScope(scope.origin, scope.rpId), scope);
  assert.deepEqual(passkeyScope('https://a.example.co.uk:8443/login', 'EXAMPLE.CO.UK'),
    { origin: 'https://a.example.co.uk:8443', rpId: 'example.co.uk' });
  assert.deepEqual(passkeyScope('http://localhost:4000/path'), { origin: 'http://localhost:4000', rpId: 'localhost' });
  for (const [address, id] of [
    ['http://example.com', 'example.com'], ['https://badexample.com', 'example.com'],
    ['https://some.example.co.uk', 'co.uk'], ['https://x.github.io', 'github.io'],
    ['https://x.github.io', 'y.github.io'], ['https://example.com', 'login.example.com'],
    ['http://127.0.0.1', '127.0.0.1'], ['https://example.com', 'example.com:443'],
    ['https://example.com', ''], ['https://example.com', null], ['file:///example.com', 'example.com']
  ]) assert.equal(passkeyScope(address, id), null, `${address} with RP ID ${id}`);
});

test('passkeys use distinct credential IDs and ES256 key pairs', () => {
  const first = newPasskey(scope, user);
  const second = newPasskey(scope, user);
  assert.equal(first.publicKey.kty, 'EC');
  assert.equal(first.publicKey.crv, 'P-256');
  assert.equal(fromWire(first.credentialId).length, 32);
  assert.notEqual(first.credentialId, second.credentialId);
  assert.notEqual(first.publicKey.x, second.publicKey.x);
  assert.equal(first.privateKey.x, first.publicKey.x);
  assert.equal(first.privateKey.y, first.publicKey.y);
});

test('none attestation encodes RP hash, flags, credential ID, and ES256 COSE public key', () => {
  const key = newPasskey(scope, user);
  const response = passkeyAttestation(key, challenge, scope.origin, true);
  const { fmt, attStmt, authData } = cbor.decodeFirstSync(fromWire(response.attestationObject));
  assert.equal(fmt, 'none');
  assert.deepEqual(attStmt, {});
  assert.deepEqual(authData, fromWire(response.authenticatorData));
  assert.deepEqual(authData.subarray(0, 32), sha256(scope.rpId));
  assert.equal(authData[32], 0x45);
  assert.equal(authData.readUInt32BE(33), 0);
  assert.deepEqual(authData.subarray(37, 53), Buffer.alloc(16));
  const idLength = authData.readUInt16BE(53);
  assert.deepEqual(authData.subarray(55, 55 + idLength), fromWire(key.credentialId));
  const cose = cbor.decodeFirstSync(authData.subarray(55 + idLength));
  assert.deepEqual(cose, new Map([
    [1, 2], [3, -7], [-1, 1], [-2, fromWire(key.publicKey.x)], [-3, fromWire(key.publicKey.y)]
  ]));
  const publicKey = createPublicKey({ key: fromWire(response.publicKey), format: 'der', type: 'spki' });
  assert.deepEqual(publicKey.export({ format: 'jwk' }), key.publicKey);
  assert.deepEqual(JSON.parse(fromWire(response.clientDataJSON)), {
    type: 'webauthn.create', challenge, origin: scope.origin, crossOrigin: false
  });
});

test('assertion binds RP, origin, challenge, user presence and signature counter', () => {
  const key = newPasskey(scope, user);
  key.signCount = 2;
  const response = passkeyAssertion(key, challenge, scope.origin, false);
  const authenticatorData = fromWire(response.authenticatorData);
  const client = fromWire(response.clientDataJSON);
  assert.deepEqual(authenticatorData.subarray(0, 32), sha256(scope.rpId));
  assert.equal(authenticatorData[32], 0x01);
  assert.equal(authenticatorData.readUInt32BE(33), 2);
  assert.equal(response.userHandle, user.id);
  assert.deepEqual(JSON.parse(client), { type: 'webauthn.get', challenge, origin: scope.origin, crossOrigin: false });
  const sig = fromWire(response.signature);
  const publicKey = createPublicKey({ key: key.publicKey, format: 'jwk' });
  assert.equal(verify('sha256', Buffer.concat([authenticatorData, sha256(client)]), publicKey, sig), true);
  assert.equal(verify('sha256', Buffer.concat([authenticatorData, sha256('another challenge')]), publicKey, sig), false);
});


test('the vault serializes concurrent assertions and isolates account lookups by RP', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'nova-passkey-test-'));
  t.after(() => rm(directory, { recursive: true }));
  const path = join(directory, 'passkeys.bin');
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'test-storage',
    encryptStringAsync: async value => Buffer.from(value),
    decryptStringAsync: async value => ({ result: value.toString() })
  };
  const active = () => {};
  const vault = passkeyVault(path, storage);
  const { id } = await vault.register(scope, user, [], challenge, false, active);
  const assertions = await Promise.all([
    vault.assert(scope, id, challenge, false, active),
    vault.assert(scope, id, challenge, false, active)
  ]);
  assert.deepEqual(assertions.map(result => fromWire(result.authenticatorData).readUInt32BE(33)), [1, 2]);
  const reopened = passkeyVault(path, storage);
  assert.deepEqual(await reopened.accounts(scope.rpId, [id]), [
    { credentialId: id, userName: user.name, userDisplayName: user.displayName }
  ]);
  assert.deepEqual(await reopened.accounts('other.com', [id]), []);
  await assert.rejects(reopened.register(scope, user, [id], challenge, false, active), { name: 'InvalidStateError' });
  const assertion = await reopened.assert(scope, id, challenge, true, active);
  assert.equal(fromWire(assertion.authenticatorData).readUInt32BE(33), 3);
});
