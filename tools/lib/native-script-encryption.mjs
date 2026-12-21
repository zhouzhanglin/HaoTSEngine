import { createCipheriv, randomBytes } from 'node:crypto';

const magic = Buffer.from('HAOTSJS1', 'ascii');
// Keep this key in sync with HaoEngineCpp's BundleKey.hpp.
const key = Buffer.from('a0aea9e546d0ceaf81635aa50a74c2f9fb69edba9509d61862f7ac1d4ec9d2d2', 'hex');

export function encryptNativeScript(source) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  cipher.setAAD(magic);
  const ciphertext = Buffer.concat([cipher.update(source), cipher.final()]);
  return Buffer.concat([magic, nonce, cipher.getAuthTag(), ciphertext]);
}
