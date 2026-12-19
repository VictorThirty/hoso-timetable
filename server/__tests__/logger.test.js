/**
 * server/logger.js 离线单测：JSON Lines 写入、字段与 data 白名单、
 * 敏感字符串剔除、5MB（可注入 maxBytes）轮转保留 .1、写日志失败回退 console 不影响调用方。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createLogger } from '../logger.js';

function makeTempDir(t, prefix = 'hoso-logger-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function readLines(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0);
}

function makeConsole() {
  const calls = { log: [], warn: [], error: [] };
  const record = (level) => (...args) => {
    calls[level].push(args.join(' '));
  };
  return {
    calls,
    impl: { log: record('log'), warn: record('warn'), error: record('error') },
  };
}

test('JSON Lines 写入、字段白名单与 5MB 轮转保留 .1', (t) => {
  const logDir = path.join(makeTempDir(t), 'logs');
  const fixedNow = Date.parse('2026-12-19T11:22:33.456Z');
  const con = makeConsole();
  const logger = createLogger({
    logDir,
    now: () => fixedNow,
    consoleImpl: con.impl,
    maxBytes: 120,
  });
  const logPath = path.join(logDir, 'server.log');
  const rotatedPath = `${logPath}.1`;

  // 1) 白名单字段 + data 递归白名单；未知键、token、代理 URL、原始响应全部剔除
  logger.info('refresh.success', {
    runId: 'run-1',
    trigger: 'schedule',
    durationMs: 42,
    code: 'ok',
    message: '更新完成',
    attempt: 2,
    data: {
      version: '0.1.0',
      port: 8787,
      launcher: 'vbs',
      dataDir: 'C:/data',
      pages: 3,
      items: 10,
      hits: 2,
      requests: 1,
      weekTotal: 5,
      seasonTotal: 7,
      bangumiMode: 'live',
      mode: 'ok',
      reason: 'due',
      path: '/api/schedule',
      bytes: 1024,
      // 不在 data 白名单中的键全部丢弃
      token: 'tok-should-not-appear',
      proxyUrl: 'http://user:pass@proxy.example:8080',
      rawResponse: '{"secret":true}',
      nested: { items: 99, secret: 'x' },
    },
    // 不在顶层白名单中的键全部丢弃
    token: 'top-token-should-not-appear',
    authorization: 'Bearer top-token-should-not-appear',
    proxyUrl: 'http://user:pass@proxy.example:8080',
    rawResponse: 'RAW-BODY-SHOULD-NOT-APPEAR',
    headers: { cookie: 'sid=1' },
    ts: '1999-01-01T00:00:00.000Z',
    level: 'error',
    event: 'hijacked',
  });

  const lines1 = readLines(logPath);
  assert.equal(lines1.length, 1);
  const record = JSON.parse(lines1[0]);
  assert.equal(record.ts, '2026-12-19T11:22:33.456Z');
  assert.equal(record.level, 'info');
  assert.equal(record.event, 'refresh.success');
  assert.equal(record.runId, 'run-1');
  assert.equal(record.trigger, 'schedule');
  assert.equal(record.durationMs, 42);
  assert.equal(record.code, 'ok');
  assert.equal(record.message, '更新完成');
  assert.equal(record.attempt, 2);
  assert.deepEqual(record.data, {
    version: '0.1.0',
    port: 8787,
    launcher: 'vbs',
    dataDir: 'C:/data',
    pages: 3,
    items: 10,
    hits: 2,
    requests: 1,
    weekTotal: 5,
    seasonTotal: 7,
    bangumiMode: 'live',
    mode: 'ok',
    reason: 'due',
    path: '/api/schedule',
    bytes: 1024,
  });
  for (const forbidden of ['tok-should-not-appear', 'pass@', 'RAW-BODY', 'secret', 'cookie', '1999-01-01', 'hijacked']) {
    assert.ok(!lines1[0].includes(forbidden), `日志不应包含 ${forbidden}`);
  }
  // 成功写入同时输出到 console（便于 npm run dev）
  assert.equal(con.calls.log.length, 1);
  assert.match(con.calls.log[0], /refresh\.success/);

  // 2) 任何字符串形如 URL 带 @ 或 token= 的值丢弃（对应字段不出现）
  const sensitiveLine = (() => {
    logger.warn('refresh.failure', {
      runId: 'token=run-secret',
      trigger: 'watchdog',
      code: 'https://user:pass@proxy.example:8080',
      message: '请求 https://user:pass@proxy.example:8080 失败',
      data: {
        reason: 'token=abc123',
        path: 'http://u:p@host/path',
        mode: 'ok',
      },
    });
    const lines = readLines(logPath);
    return lines[lines.length - 1];
  })();
  const sensitive = JSON.parse(sensitiveLine);
  assert.equal(sensitive.level, 'warn');
  assert.equal(sensitive.event, 'refresh.failure');
  assert.equal(sensitive.trigger, 'watchdog');
  assert.equal(sensitive.runId, undefined);
  assert.equal(sensitive.code, undefined);
  assert.equal(sensitive.message, undefined);
  assert.deepEqual(sensitive.data, { mode: 'ok' });
  assert.ok(!sensitiveLine.includes('pass@'));
  assert.ok(!sensitiveLine.includes('token='));
  assert.ok(!sensitiveLine.includes('abc123'));
  // warn 输出到 console.warn
  assert.equal(con.calls.warn.length, 1);

  // 3) error 级别 + data 数组递归过滤（对象继续按白名单，敏感字符串元素丢弃）
  logger.error('http.error', {
    runId: 'run-3',
    code: 'internal_error',
    message: '服务内部错误',
    data: {
      pages: [{ items: 2, token: 'nope' }, 'http://a:b@c', 5],
      reason: 'boom',
    },
  });
  const lines3 = readLines(logPath);
  const errorRecord = JSON.parse(lines3[lines3.length - 1]);
  assert.equal(errorRecord.level, 'error');
  assert.equal(errorRecord.event, 'http.error');
  assert.deepEqual(errorRecord.data, { pages: [{ items: 2 }, 5], reason: 'boom' });
  assert.equal(con.calls.error.length, 1);

  // 4) 轮转：写入前当前文件超过 maxBytes → 先删旧 .1、当前改名为 .1、再写新文件
  const rotDir = makeTempDir(t, 'hoso-rot-');
  const rotConsole = makeConsole();
  const rot = createLogger({ logDir: rotDir, now: () => fixedNow, consoleImpl: rotConsole.impl, maxBytes: 100 });
  const rotLog = path.join(rotDir, 'server.log');
  const rot1 = `${rotLog}.1`;
  const big = (ch) => ch.repeat(160);

  rot.info('first', { message: big('A') });
  assert.ok(fs.statSync(rotLog).size > 100, '第一行应超过 maxBytes');
  assert.equal(fs.existsSync(rot1), false);

  rot.info('second', { message: big('B') });
  assert.equal(fs.existsSync(rot1), true);
  assert.equal(readLines(rot1).length, 1);
  assert.equal(JSON.parse(readLines(rot1)[0]).event, 'first');
  assert.equal(readLines(rotLog).length, 1);
  assert.equal(JSON.parse(readLines(rotLog)[0]).event, 'second');

  // 第三次写入：当前文件再次超限 → 旧 .1 被删除，second 进入 .1，third 写入新文件
  rot.info('third', { message: big('C') });
  const rot1Lines = readLines(rot1);
  const rotLines = readLines(rotLog);
  assert.equal(rot1Lines.length, 1);
  assert.equal(JSON.parse(rot1Lines[0]).event, 'second');
  assert.equal(rotLines.length, 1);
  assert.equal(JSON.parse(rotLines[0]).event, 'third');
  assert.ok(!fs.readFileSync(rot1, 'utf8').includes('first'), '旧 .1 应被删除');

  // 5) 追加写入（不覆盖）：同一 logDir 的第二个 logger 追加到已有文件
  const appendDir = makeTempDir(t, 'hoso-append-');
  const appendConsole = makeConsole();
  createLogger({ logDir: appendDir, consoleImpl: appendConsole.impl, maxBytes: 1024 * 1024 }).info('one');
  createLogger({ logDir: appendDir, consoleImpl: appendConsole.impl, maxBytes: 1024 * 1024 }).info('two');
  const appendLines = readLines(path.join(appendDir, 'server.log'));
  assert.equal(appendLines.length, 2);
  assert.equal(JSON.parse(appendLines[0]).event, 'one');
  assert.equal(JSON.parse(appendLines[1]).event, 'two');
  // 没传 fields 时仅含 ts/level/event
  assert.deepEqual(Object.keys(JSON.parse(appendLines[1])), ['ts', 'level', 'event']);
});

test('写日志失败回退 console，不影响调用方', (t) => {
  // 1) 写入抛错：不传播、console 收到错误与原始行
  const con1 = makeConsole();
  let appendCalls = 0;
  const failingAppendFs = {
    mkdirSync() {},
    statSync() {
      return { size: 0 };
    },
    appendFileSync() {
      appendCalls += 1;
      const error = new Error('EACCES: permission denied');
      error.code = 'EACCES';
      throw error;
    },
    unlinkSync() {},
    renameSync() {},
  };
  const logger1 = createLogger({
    logDir: path.join(os.tmpdir(), 'hoso-never-created'),
    consoleImpl: con1.impl,
    fsImpl: failingAppendFs,
  });
  assert.doesNotThrow(() => logger1.info('refresh.start', { runId: 'run-fail', trigger: 'startup' }));
  assert.equal(appendCalls, 1);
  assert.equal(con1.calls.error.length, 1);
  assert.match(con1.calls.error[0], /日志写入失败/);
  assert.match(con1.calls.log.join('\n'), /refresh\.start/);

  // 2) 轮转 rename 失败同样回退 console 且不传播
  const con2 = makeConsole();
  const failingRenameFs = {
    mkdirSync() {},
    statSync() {
      return { size: 9999 };
    },
    appendFileSync() {
      throw new Error('should not be reached');
    },
    unlinkSync() {
      const error = new Error('ENOENT');
      error.code = 'ENOENT';
      throw error;
    },
    renameSync() {
      const error = new Error('EPERM: operation not permitted');
      error.code = 'EPERM';
      throw error;
    },
  };
  const logger2 = createLogger({
    logDir: makeTempDir(t),
    maxBytes: 10,
    consoleImpl: con2.impl,
    fsImpl: failingRenameFs,
  });
  assert.doesNotThrow(() => logger2.warn('schedule.due', { message: '轮转失败回退' }));
  assert.equal(con2.calls.error.length, 1);
  assert.match(con2.calls.error[0], /日志写入失败/);
  assert.match(con2.calls.log.join('\n'), /schedule\.due/);

  // 3) console 自身抛错也不影响调用方
  const throwingConsole = {
    log() {
      throw new Error('console broken');
    },
    warn() {
      throw new Error('console broken');
    },
    error() {
      throw new Error('console broken');
    },
  };
  const logger3 = createLogger({
    logDir: makeTempDir(t),
    consoleImpl: throwingConsole,
    fsImpl: failingAppendFs,
  });
  assert.doesNotThrow(() => logger3.error('server.stop', { message: '停止' }));

  // 4) 未配置 logDir 时仅输出 console，不抛错
  const con4 = makeConsole();
  const consoleOnly = createLogger({ consoleImpl: con4.impl });
  assert.doesNotThrow(() => consoleOnly.info('server.start', { data: { port: 8787 } }));
  assert.equal(con4.calls.log.length, 1);
  assert.match(con4.calls.log[0], /server\.start/);
});
