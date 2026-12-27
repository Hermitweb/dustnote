/** 扩展加密原语的类型声明（实现见 crypto.js，与 @dustnote/shared 逐字节等价） */
export interface KdfParams {
  algorithm?: 'argon2id' | 'pbkdf2';
  m?: number;
  t?: number;
  p?: number;
  iterations?: number;
  dkLen?: number;
}

export interface Ciphertext {
  v: number;
  k: number;
  n: string;
  c: string;
  a?: number;
}

export interface DerivedSecrets {
  kek: Uint8Array;
  authKey: Uint8Array;
}

export interface NotePlaintext {
  title: string;
  content: string;
  tags: string[];
}

export interface NoteCipherEnvelope {
  v: number;
  payload: Ciphertext;
}

export function encodeUtf8(s: string): Uint8Array;
export function decodeUtf8(b: Uint8Array): string;
export function toBase64(b: Uint8Array): string;
export function fromBase64(s: string): Uint8Array;
export function randomUuid(): string;
export function hkdf(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: string,
  length?: number
): Promise<Uint8Array>;
export function deriveSecrets(
  secret: string,
  salt: Uint8Array,
  params?: KdfParams
): Promise<DerivedSecrets>;
export function encrypt(
  key: Uint8Array,
  plaintext: Uint8Array,
  keyVersion?: number,
  aad?: Uint8Array
): Promise<Ciphertext>;
export function decrypt(key: Uint8Array, blob: Ciphertext, aad?: Uint8Array): Promise<Uint8Array>;
export function noteAad(entityId: string, userId: string): Uint8Array;
export function unwrapKey(kek: Uint8Array, wrapped: Ciphertext): Promise<Uint8Array>;
export function wrapKey(kek: Uint8Array, key: Uint8Array): Promise<Ciphertext>;
export function zeroize(buf: Uint8Array | null | undefined): void;
export function encryptNote(
  masterKey: Uint8Array,
  plaintext: NotePlaintext,
  aad?: Uint8Array
): Promise<{ envelope: NoteCipherEnvelope; json: string }>;
export function decryptNote(
  masterKey: Uint8Array,
  envelope: NoteCipherEnvelope,
  aad?: Uint8Array
): Promise<NotePlaintext>;
export function parseEnvelope(raw: string): NoteCipherEnvelope;
