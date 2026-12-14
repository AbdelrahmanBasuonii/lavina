import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const encodedKey = process.env.ENCRYPTION_KEY;
if (!encodedKey) throw new Error('ENCRYPTION_KEY is missing');

let key;
try {
  key = Buffer.from(encodedKey, 'base64');
} catch {
  throw new Error('ENCRYPTION_KEY is invalid');
}
if (key.length !== 32) throw new Error('ENCRYPTION_KEY is invalid');

// enc:v1 stores iv, auth tag, and ciphertext separately so a format change can
// remain distinguishable from legacy plaintext rows during future key rotation.
export const encryptField = (value) => {
  if (value == null || value === '') return value;
  const plaintext = typeof value === 'string' ? value : String(value);
  if (plaintext.startsWith('enc:v1:')) return plaintext;

  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
};

export const decryptField = (value) => {
  if (value == null || value === '') return value;
  const ciphertext = typeof value === 'string' ? value : String(value);
  if (!ciphertext.startsWith('enc:v1:')) return ciphertext;

  const parts = ciphertext.split(':');
  if (parts.length !== 5) throw new Error('decryption failed');
  try {
    const iv = Buffer.from(parts[2], 'base64');
    const tag = Buffer.from(parts[3], 'base64');
    const encrypted = Buffer.from(parts[4], 'base64');
    if (iv.length !== 12 || tag.length !== 16) throw new Error();
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('decryption failed');
  }
};

export const encryptFields = (obj, keys) => {
  const result = { ...obj };
  for (const keyName of keys) result[keyName] = encryptField(result[keyName]);
  return result;
};

export const decryptFields = (obj, keys) => {
  if (!obj) return obj;
  const result = { ...obj };
  for (const keyName of keys) result[keyName] = decryptField(result[keyName]);
  return result;
};
