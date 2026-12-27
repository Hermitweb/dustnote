/** mobile/scripts/ota-build.mjs 的类型声明（供 src/ 下的单测与 TS 引用） */
import type { KeyObject } from 'node:crypto';

export const ALGORITHM: 'ecdsa-p256-sha256';
export const BUNDLE_NAME: 'dustnote-android.bundle';
export const META_NAME: 'dustnote-android.bundle.json';

export interface OtaMeta {
  format: number;
  platform: 'android';
  version: string;
  runtimeVersion: string;
  hash: string;
  signature: string;
  algorithm: typeof ALGORITHM;
  assets?: string[];
  builtAt: string;
}

export function publicKeyFromHex(hex: string): KeyObject;
export function loadPublicKey(): KeyObject;
export function signBundle(bytes: Buffer, privateKeyPem: string): string;
export function verifyBundle(bytes: Buffer, signatureBase64: string, publicKey: KeyObject): boolean;
export function generateKeyPair(): { privateKeyPkcs8Pem: string; publicKeySpkiDerHex: string };
export function validateMeta(input: unknown): OtaMeta;
export function isHermesBytecode(buf: unknown): boolean;
export function hermesBytecodeVersion(buf: Buffer): number | null;
export function buildOtaBundle(options?: { outDir?: string; version?: string }): {
  outDir: string;
  bundle: string;
  meta: string;
  metaJson: OtaMeta;
  bytes: number;
};
export function verifyOtaBundle(
  bundlePath: string,
  metaPath: string,
  publicKey?: KeyObject
): OtaMeta;
