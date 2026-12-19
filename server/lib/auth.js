/**
 * 管理口令校验（§6.4）：`Authorization: Bearer <token>` 与期望 token 双方先做
 * SHA-256 再 timingSafeEqual，避免长度/逐字节比较泄漏。
 */

import { createHash, timingSafeEqual } from 'node:crypto';

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * 校验 Bearer 头。token 为空、头缺失/格式错误或内容不一致一律返回 false。
 */
export function verifyBearer(header, token) {
  if (typeof header !== 'string' || typeof token !== 'string' || token === '') return false;
  const trimmed = header.trim();
  const match = /^bearer[ \t]+(.+)$/i.exec(trimmed);
  if (!match) return false;
  const provided = match[1].trim();
  if (provided === '') return false;
  const expectedDigest = sha256(token);
  const providedDigest = sha256(provided);
  return timingSafeEqual(expectedDigest, providedDigest);
}
