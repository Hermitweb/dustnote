/**
 * 移动端分享创建（统一封装）
 *
 * shareKey 只在本地生成，服务端永远见不到明文密钥；密钥放 URL fragment。
 * 支持可选访问密码与有效期（服务端 /shares 契约：password 4-64 位、expiresIn 秒）。
 */

import {
  encryptString,
  randomBytes,
  wrapKey,
  toBase64Url,
  type NotePlaintext,
} from '@dustnote/shared';
import { api } from '../api';
import { resolveBaseUrl } from './mode-store';

export interface CreateShareOptions {
  password?: string;
  /** 有效期（秒）；0 / undefined = 永不过期 */
  expiresIn?: number;
}

export async function createShareUrl(
  masterKey: Uint8Array,
  noteId: string,
  plain: NotePlaintext,
  opts: CreateShareOptions = {}
): Promise<string> {
  const shareKey = randomBytes(32);
  const ciphertext = await encryptString(shareKey, JSON.stringify(plain));
  const wrappedShareKey = await wrapKey(masterKey, shareKey);
  const body: Record<string, unknown> = { noteId, ciphertext, wrappedShareKey };
  const password = opts.password?.trim();
  if (password) body.password = password;
  if (opts.expiresIn && opts.expiresIn > 0) body.expiresIn = opts.expiresIn;
  const data = await api.post<{ token: string }>('/shares', body);
  const baseUrl = resolveBaseUrl().replace(/\/api\/v1$/, '');
  return `${baseUrl}/share/${data.token}#${toBase64Url(shareKey)}`;
}
