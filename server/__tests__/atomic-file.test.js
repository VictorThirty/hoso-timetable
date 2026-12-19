import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { atomicWriteFile } from '../lib/atomic-file.js';
import { RefreshError } from '../lib/errors.js';

function createFakeFs(initial = {}) {
  const files = new Map(Object.entries(initial));
  const state = {
    files,
    opens: [],
    syncs: 0,
    closes: 0,
    unlinks: [],
    mkdirs: [],
    renames: [],
    renameHook: null,
    writeError: null,
  };

  const fsImpl = {
    async mkdir(dir, opts) {
      state.mkdirs.push({ dir, opts });
    },
    async open(p, flags) {
      state.opens.push({ p, flags });
      let data = '';
      return {
        async writeFile(chunk) {
          if (state.writeError) throw state.writeError;
          data = typeof chunk === 'string' ? chunk : String(chunk);
        },
        async sync() {
          state.syncs += 1;
        },
        async close() {
          state.closes += 1;
          files.set(p, data);
        },
      };
    },
    async rename(from, to) {
      state.renames.push({ from, to });
      if (state.renameHook) await state.renameHook(from, to, state.renames.length);
      if (!files.has(from)) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      files.set(to, files.get(from));
      files.delete(from);
    },
    async unlink(p) {
      state.unlinks.push(p);
      files.delete(p);
    },
  };
  return { fsImpl, state };
}

const eperm = () => Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });

test('先写临时文件再 rename；EPERM 按 50/150/400ms 重试成功', async () => {
  const target = path.join('/data', 'cache', 'schedule.json');
  const { fsImpl, state } = createFakeFs({ [target]: 'old-content' });
  state.renameHook = (from, to, call) => {
    if (call <= 3) throw eperm();
  };
  const sleeps = [];
  const sleepImpl = async (ms) => {
    sleeps.push(ms);
  };

  await atomicWriteFile(target, 'new-content', { fsImpl, sleepImpl });

  assert.equal(state.files.get(target), 'new-content');
  assert.equal(state.renames.length, 4);
  assert.deepEqual(sleeps, [50, 150, 400]);
  assert.equal(state.syncs, 1);
  assert.equal(state.closes, 1);

  // 临时文件与目标同目录且以 .tmp- 开头，成功后无残留
  const tmpPath = state.renames[0].from;
  assert.equal(path.dirname(tmpPath), path.dirname(target));
  assert.ok(path.basename(tmpPath).startsWith('.tmp-'));
  assert.deepEqual(
    [...state.files.keys()].filter((key) => key.includes('.tmp-')),
    [],
  );
  assert.equal(state.renames.every((r) => r.to === target), true);
  assert.equal(state.opens[0].p, tmpPath);
});

test('重试耗尽保留旧文件并抛 cache_io，无残留 tmp', async () => {
  const target = path.join('/data', 'cache', 'schedule.json');
  const { fsImpl, state } = createFakeFs({ [target]: 'old-content' });
  state.renameHook = () => {
    throw eperm();
  };
  const sleeps = [];
  const sleepImpl = async (ms) => {
    sleeps.push(ms);
  };

  await assert.rejects(
    atomicWriteFile(target, 'new-content', { fsImpl, sleepImpl }),
    (err) => {
      assert.ok(err instanceof RefreshError);
      assert.equal(err.code, 'cache_io');
      return true;
    },
  );

  assert.equal(state.files.get(target), 'old-content');
  assert.deepEqual(sleeps, [50, 150, 400]);
  assert.equal(state.renames.length, 4);
  assert.deepEqual(
    [...state.files.keys()].filter((key) => key.includes('.tmp-')),
    [],
  );
  assert.equal(state.unlinks.length, 1);
  assert.equal(state.unlinks[0], state.renames[0].from);
});

test('非 EPERM/EACCES/EBUSY 的 rename 错误不重试，清理临时文件并抛 cache_io', async () => {
  const target = path.join('/data', 'cache', 'schedule.json');
  const { fsImpl, state } = createFakeFs({ [target]: 'old-content' });
  state.renameHook = () => {
    throw Object.assign(new Error('EIO'), { code: 'EIO' });
  };
  const sleeps = [];
  const sleepImpl = async (ms) => {
    sleeps.push(ms);
  };

  await assert.rejects(
    atomicWriteFile(target, 'new-content', { fsImpl, sleepImpl }),
    (err) => err instanceof RefreshError && err.code === 'cache_io',
  );
  assert.equal(state.renames.length, 1);
  assert.deepEqual(sleeps, []);
  assert.equal(state.files.get(target), 'old-content');
  assert.equal(state.unlinks.length, 1);
});

test('写入临时文件失败时保留旧文件、清理并抛 cache_io', async () => {
  const target = path.join('/data', 'cache', 'schedule.json');
  const { fsImpl, state } = createFakeFs({ [target]: 'old-content' });
  state.writeError = Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
  const sleeps = [];

  await assert.rejects(
    atomicWriteFile(target, 'new-content', { fsImpl, sleepImpl: async (ms) => sleeps.push(ms) }),
    (err) => err instanceof RefreshError && err.code === 'cache_io',
  );
  assert.equal(state.files.get(target), 'old-content');
  assert.equal(state.renames.length, 0);
  assert.deepEqual(sleeps, []);
  assert.deepEqual(
    [...state.files.keys()].filter((key) => key.includes('.tmp-')),
    [],
  );
  assert.equal(state.unlinks.length, 1);
});
