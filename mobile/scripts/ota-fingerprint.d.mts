/** mobile/scripts/ota-fingerprint.mjs 的类型声明（供 src/ 下的单测与 TS 引用） */
export function normalizeLineEndings(buf: Buffer): Buffer;
export function normalizeGradle(text: string): string;
export function normalizeGradleWrapper(text: string): string;
export function resolvePackageDir(name: string, mobileDir: string): string | null;
export function computeNativeFingerprint(mobileDir: string): {
  fingerprint: string;
  inputs: Record<string, string>;
};
export function printFingerprint(mobileDir: string): void;
