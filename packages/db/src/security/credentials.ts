import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, privateDecrypt, publicEncrypt, randomBytes, type KeyObject } from 'node:crypto';

export type Seal = (value: string, context: string) => string;
export type Unseal = (value: string, context: string) => string;
export interface PortalCredentials { seal: Seal; verifierKey: Buffer }

function requireRsa(key: KeyObject): KeyObject {
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
    throw new Error('Las claves de entrega deben usar RSA de al menos 2048 bits.');
  }
  return key;
}

function keyId(publicKey: KeyObject): string {
  return createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
}

export function createSealer(publicPemB64: string): Seal {
  const pem = Buffer.from(publicPemB64, 'base64');
  if (!pem.toString().startsWith('-----BEGIN PUBLIC KEY-----')) throw new Error('Configurá una clave pública de entrega.');
  const key = requireRsa(createPublicKey(pem));
  const id = keyId(key);
  return (value, context) => {
    const dataKey = randomBytes(32);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', dataKey, nonce).setAAD(Buffer.from(context));
    const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const wrapped = publicEncrypt({ key, oaepHash: 'sha256' }, dataKey);
    return ['v1', id, ...[wrapped, nonce, cipher.getAuthTag(), body].map((part) => part.toString('base64url'))].join('.');
  };
}

export function createUnsealer(privatePemsB64: string[]): Unseal {
  const keys = new Map(privatePemsB64.map((pem) => {
    const key = requireRsa(createPrivateKey(Buffer.from(pem, 'base64')));
    return [keyId(createPublicKey(key)), key];
  }));
  return (value, context) => {
    const [version, id, wrapped, nonce, tag, body, ...extra] = value.split('.');
    const key = id && keys.get(id);
    if (version !== 'v1' || !key || !wrapped || !nonce || !tag || !body || extra.length) throw new Error('Credencial cifrada inválida.');
    const dataKey = privateDecrypt({ key, oaepHash: 'sha256' }, Buffer.from(wrapped, 'base64url'));
    const cipher = createDecipheriv('aes-256-gcm', dataKey, Buffer.from(nonce, 'base64url'), { authTagLength: 16 });
    cipher.setAAD(Buffer.from(context));
    cipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([cipher.update(Buffer.from(body, 'base64url')), cipher.final()]).toString('utf8');
  };
}

export const portalDeliveryContext = (tenantId: string, clinicId: string, challengeId: string) => `portal-code:${tenantId}:${clinicId}:${challengeId}`;
export const webhookSigningContext = (tenantId: string, endpointId: string) => `webhook-signing:${tenantId}:${endpointId}`;
