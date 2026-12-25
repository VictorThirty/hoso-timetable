import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FOLLOWS_IMPORT_FLAG_KEY,
  FOLLOWS_QUEUE_STORAGE_KEY,
  FOLLOWS_STORAGE_KEY,
  applyFollowOverlay,
  isValidFollowMediaId,
  normalizeFollowBatchOps,
  parseFollowQueue,
  parseFollowsEnvelope,
  serializeFollowQueue,
} from '../../shared/follows.js';

test('追番同步纯函数：队列解析、绝对赋值叠加、批量校验与包络校验', () => {
  assert.equal(FOLLOWS_STORAGE_KEY, 'hoso-follows');
  assert.equal(FOLLOWS_QUEUE_STORAGE_KEY, 'hoso-follows-pending-v1');
  assert.equal(FOLLOWS_IMPORT_FLAG_KEY, 'hoso-follows-imported-v1');

  assert.equal(isValidFollowMediaId(123), true);
  assert.equal(isValidFollowMediaId(0), false);
  assert.equal(isValidFollowMediaId(1.5), false);
  assert.equal(isValidFollowMediaId('123'), false);

  assert.deepEqual(parseFollowQueue('not-json'), []);
  assert.deepEqual(parseFollowQueue('{}'), []);
  assert.deepEqual(
    parseFollowQueue(
      JSON.stringify([
        { mediaId: 10, followed: true },
        { mediaId: 20, followed: true },
        { mediaId: 10, followed: false },
        { mediaId: 'bad', followed: true },
        null,
      ]),
    ),
    [
      { mediaId: 10, followed: false },
      { mediaId: 20, followed: true },
    ],
  );

  const serialized = serializeFollowQueue([{ mediaId: 5, followed: true }, { mediaId: 5, followed: false }]);
  assert.deepEqual(parseFollowQueue(serialized), [{ mediaId: 5, followed: false }]);

  assert.deepEqual(applyFollowOverlay([3, 1, 3], [{ mediaId: 3, followed: false }, { mediaId: 2, followed: true }]), [1, 2]);
  assert.deepEqual(applyFollowOverlay(null, null), []);

  assert.equal(normalizeFollowBatchOps([]), null);
  assert.equal(normalizeFollowBatchOps([{ mediaId: 1, followed: true }], 0), null);
  assert.equal(normalizeFollowBatchOps([{ mediaId: 1, followed: 'yes' }]), null);
  assert.deepEqual(
    normalizeFollowBatchOps([
      { mediaId: 2, followed: true },
      { mediaId: 1, followed: true },
      { mediaId: 2, followed: false },
    ]),
    [
      { mediaId: 1, followed: true },
      { mediaId: 2, followed: false },
    ],
  );

  assert.deepEqual(
    parseFollowsEnvelope({ mediaIds: [9, 2, 9], revision: 4, serverNow: '2026-12-25T00:00:00.000Z' }),
    { mediaIds: [2, 9], revision: 4 },
  );
  assert.equal(parseFollowsEnvelope({ mediaIds: [0], revision: 1, serverNow: 'x' }), null);
  assert.equal(parseFollowsEnvelope({ mediaIds: [], revision: -1, serverNow: 'x' }), null);
  assert.equal(parseFollowsEnvelope(null), null);
});
