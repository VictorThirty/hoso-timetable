/**
 * 原子写文件：同目录临时文件 → writeFile → fsync → close → rename 覆盖目标。
 *
 * Windows 上 rename 遇 EPERM/EACCES/EBUSY 按 retryDelays（默认 50/150/400ms）重试；
 * 失败时保留旧目标文件、清理临时文件，并抛 RefreshError('cache_io')。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import { RefreshError } from './errors.js';

const DEFAULT_RETRY_DELAYS = [50, 150, 400];
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

const defaultSleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

function makeTempPath(filePath) {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const unique = `${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
  return path.join(dir, `.tmp-${base}-${unique}`);
}

function errorCode(error) {
  return error && typeof error.code === 'string' ? error.code : null;
}

/**
 * 原子写入 filePath。失败抛 RefreshError('cache_io')（cause 保留原始错误，不暴露给 API）。
 */
export async function atomicWriteFile(
  filePath,
  data,
  { fsImpl = fs.promises, retryDelays = DEFAULT_RETRY_DELAYS, sleepImpl = defaultSleep } = {},
) {
  const delays = Array.isArray(retryDelays) ? retryDelays : DEFAULT_RETRY_DELAYS;
  const tmpPath = makeTempPath(filePath);
  let tmpCreated = false;
  let handle = null;

  const cleanup = async () => {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // 忽略关闭失败，继续清理
      }
      handle = null;
    }
    if (tmpCreated) {
      try {
        await fsImpl.unlink(tmpPath);
      } catch {
        // 临时文件可能已被 rename 或不存在
      }
      tmpCreated = false;
    }
  };

  try {
    if (typeof fsImpl.mkdir === 'function') {
      await fsImpl.mkdir(path.dirname(filePath), { recursive: true });
    }
    handle = await fsImpl.open(tmpPath, 'w');
    tmpCreated = true;
    await handle.writeFile(data);
    if (typeof handle.sync === 'function') await handle.sync();
    await handle.close();
    handle = null;

    let lastError = null;
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      try {
        await fsImpl.rename(tmpPath, filePath);
        tmpCreated = false;
        return;
      } catch (error) {
        lastError = error;
        if (!RETRYABLE_RENAME_CODES.has(errorCode(error)) || attempt >= delays.length) {
          break;
        }
        await sleepImpl(delays[attempt]);
      }
    }
    throw lastError ?? new Error('rename failed');
  } catch (error) {
    await cleanup();
    if (error instanceof RefreshError) throw error;
    throw new RefreshError('cache_io', undefined, { cause: error });
  }
}
