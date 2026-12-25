/**
 * 服务唯一可执行入口：加载配置 → 检查 dist → 装配运行时 → manager.init → listen →
 * 配置服务超时 → 记录 server.start → scheduler.start（触发启动补刷）。
 *
 * - 配置错误打印中文并以 error.exitCode（默认 1）返回；非 devApi 且 dist/index.html 缺失
 *   返回 1 并提示“请先运行 npm run build”。
 * - SIGINT/SIGTERM：停止调度、关闭服务器、以 0 退出。
 * - uncaughtException/unhandledRejection：记日志后以 1 退出。
 * - main() 可被测试导入但不自动执行（import.meta.url === pathToFileURL(process.argv[1]).href）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { loadConfig } from './config.js';
import { APP_VERSION, createRuntime } from './runtime.js';

export async function main(options = {}) {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const stderr = typeof options.stderr === 'function' ? options.stderr : (line) => console.error(line);

  let config;
  try {
    config = loadConfig({ argv, env });
  } catch (error) {
    stderr(`[hoso-timetable] ${error && error.message ? error.message : String(error)}`);
    return Number.isInteger(error?.exitCode) ? error.exitCode : 1;
  }

  const distIndex = path.join(config.distDir, 'index.html');
  if (!config.devApi && !fs.existsSync(distIndex)) {
    stderr('[hoso-timetable] 请先运行 npm run build 构建前端。');
    return 1;
  }

  const runtime = createRuntime(config);
  const { app, manager, scheduler, logger, presence } = runtime;

  await manager.init();

  const server = app.listen(config.port, config.host);
  server.requestTimeout = config.requestTimeoutMs;
  server.headersTimeout = config.headersTimeoutMs;
  server.keepAliveTimeout = config.keepAliveTimeoutMs;

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.once('listening', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
  } catch (error) {
    logger.error('server.error', {
      code: typeof error?.code === 'string' ? error.code : 'listen_failed',
      message: `无法监听 ${config.host}:${config.port}，请检查端口是否被占用。`,
    });
    stderr(`[hoso-timetable] 无法监听 ${config.host}:${config.port}：${error?.code ?? '未知错误'}`);
    try {
      runtime.close();
    } catch {
      // 忽略关闭存储异常
    }
    return 1;
  }

  logger.info('server.start', {
    data: {
      version: APP_VERSION,
      port: config.port,
      dataDir: config.dataDir,
      launcher: typeof env.HOSO_LAUNCHER === 'string' && env.HOSO_LAUNCHER !== '' ? env.HOSO_LAUNCHER : 'direct',
    },
  });

  scheduler.start();

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      scheduler.stop();
    } catch {
      // 忽略停止调度异常，继续关闭服务器
    }
    try {
      if (presence && typeof presence.stop === 'function') presence.stop();
    } catch {
      // 忽略停止在线登记异常，继续关闭服务器
    }
    logger.info('server.stop', { data: { reason: signal } });
    server.close(() => {
      try {
        runtime.close();
      } catch {
        // 忽略关闭存储异常
      }
      process.exitCode = 0;
    });
    if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
    const forceTimer = setTimeout(() => {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    }, 3000);
    if (typeof forceTimer.unref === 'function') forceTimer.unref();
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  const onFatal = (event, error) => {
    logger.error('server.fatal', {
      code: typeof error?.code === 'string' && error.code !== '' ? error.code : event,
      message: '服务发生未处理的错误，即将退出。',
    });
    try {
      runtime.close();
    } catch {
      // 忽略关闭存储异常
    }
    process.exit(1);
  };
  process.on('uncaughtException', (error) => onFatal('uncaughtException', error));
  process.on('unhandledRejection', (reason) => onFatal('unhandledRejection', reason));

  // 关闭网页自动停机：所有客户端离开且宽限期满后，presence 触发 onIdle → 优雅停机。
  // presence.start() 同时清除上次遗留的 idle-stop.flag，让看门狗恢复正常守护。
  if (presence && typeof presence.setOnIdle === 'function' && typeof presence.start === 'function') {
    presence.setOnIdle(() => shutdown('idle'));
    presence.start();
  }

  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => {
      if (Number.isInteger(code) && code !== 0) process.exitCode = code;
    },
    (error) => {
      console.error(`[hoso-timetable] ${error && error.message ? error.message : String(error)}`);
      process.exitCode = 1;
    },
  );
}
