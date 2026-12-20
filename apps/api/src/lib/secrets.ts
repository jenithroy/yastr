const VERSION_PREFIX = 'v1';

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error('Invalid hex payload');
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toBase64Url(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(encoded: string): Uint8Array {
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (encoded.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function deriveAesKey(keyMaterial: string): Promise<CryptoKey> {
  if (!keyMaterial || keyMaterial.length < 16) {
    throw new Error('TOKEN_ENCRYPTION_KEY must be at least 16 characters');
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(keyMaterial));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function deriveHmacKey(keyMaterial: string): Promise<CryptoKey> {
  if (!keyMaterial || keyMaterial.length < 16) {
    throw new Error('TOKEN_ENCRYPTION_KEY must be at least 16 characters');
  }
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(keyMaterial),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

/**
 * Encrypts a secret (e.g. OAuth access/refresh token) with AES-256-GCM.
 * Output format: `v1:<ivHex>:<cipherHex>`
 */
export async function encryptSecret(plaintext: string, keyMaterial: string): Promise<string> {
  const key = await deriveAesKey(keyMaterial);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  return `${VERSION_PREFIX}:${bytesToHex(iv)}:${bytesToHex(new Uint8Array(cipherBuf))}`;
}

/**
 * Decrypts a secret produced by `encryptSecret`.
 */
export async function decryptSecret(ciphertext: string, keyMaterial: string): Promise<string> {
  const parts = ciphertext.split(':');
  if (parts.length !== 3 || parts[0] !== VERSION_PREFIX) {
    throw new Error('Unsupported encrypted secret format');
  }
  const iv = hexToBytes(parts[1]!);
  const cipherBytes = hexToBytes(parts[2]!);
  const key = await deriveAesKey(keyMaterial);
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    cipherBytes as BufferSource,
  );
  return new TextDecoder().decode(plainBuf);
}

export type OAuthStateProvider = 'graph' | 'gmail' | 'xero' | 'quickbooks' | 'sage';

const VALID_OAUTH_PROVIDERS = new Set<string>(['graph', 'gmail', 'xero', 'quickbooks', 'sage']);

export interface OAuthStatePayload {
  company_id: string;
  user_id: string;
  provider: OAuthStateProvider;
  exp: number; // Unix epoch seconds
}

/**
 * Creates an HMAC-SHA256 signed OAuth CSRF state parameter.
 */
export async function signOAuthState(payload: OAuthStatePayload, keyMaterial: string): Promise<string> {
  const key = await deriveHmacKey(keyMaterial);
  const body = toBase64Url(JSON.stringify(payload));
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  const sig = toBase64Url(new Uint8Array(sigBuf));
  return `${body}.${sig}`;
}

/**
 * Verifies an HMAC-SHA256 signed OAuth CSRF state parameter and checks expiration.
 */
export async function verifyOAuthState(
  state: string,
  keyMaterial: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<OAuthStatePayload | null> {
  const parts = state.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;

  try {
    const key = await deriveHmacKey(keyMaterial);
    const sigBytes = fromBase64Url(sig);
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      sigBytes as BufferSource,
      new TextEncoder().encode(body),
    );
    if (!valid) return null;

    const decoded = JSON.parse(new TextDecoder().decode(fromBase64Url(body))) as OAuthStatePayload;
    if (
      !decoded ||
      typeof decoded.company_id !== 'string' ||
      typeof decoded.user_id !== 'string' ||
      !VALID_OAUTH_PROVIDERS.has(decoded.provider) ||
      typeof decoded.exp !== 'number' ||
      decoded.exp < nowSec
    ) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}
