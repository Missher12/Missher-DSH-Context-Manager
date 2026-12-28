import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

// Read the isolated, closed host log. Text alone cannot distinguish the two identical sends.
export function verifyQueue(root) {
  const logs = globSync('dsh/sessions/*/*/session.v4.jsonl.zstd', { cwd: root })
  assert.equal(logs.length, 1)
  const raw = zstdDecompressSync(readFileSync(join(root, logs[0]))).toString()
  const rows = raw.trim().split('\n').map(line => JSON.parse(line))
  const events = type => rows.filter(row => row.type === type)
  const only = (list, name) => {
    assert.equal(list.length, 1, name)
    return list[0]
  }
  const attempt = only(events('assistant/attempt').filter(row =>
    JSON.stringify(row.data.stream).includes('CONTEXT_MANAGER_REBUILD_REQUIRED')), 'plugin rebuild')
  const start = only(events('compaction/start'), 'start')
  const summary = only(events('compaction/summary'), 'summary')
  const checkpoint = only(events('user/message').filter(row =>
    row.data.source.kind === 'compact-checkpoint'), 'checkpoint')
  const end = only(events('compaction/end'), 'end')
  assert.ok(!end.data.error && start.data.compactionId)
  assert.equal(summary.data.compactionId, start.data.compactionId)
  assert.equal(checkpoint.data.source.compactionId, start.data.compactionId)
  assert.equal(end.data.compactionId, start.data.compactionId)
  assert.ok(attempt.seq < start.seq && start.seq < summary.seq && summary.seq < checkpoint.seq && checkpoint.seq < end.seq)

  const pending = [], withdrawn = [], claimed = []
  const markers = new Map()
  const marker = message => message.content[0].text.split(' ')[0]
  for (const event of rows) {
    if (event.seq <= start.seq || !event.type?.startsWith('agent/inbox')) continue
    const { target, inserted, removedCount, start: index } = event.data
    assert.equal(target, 'next-turn')
    for (const item of inserted) {
      const id = item.source.rpcId
      assert.ok(id && !markers.has(id) && event.seq < end.seq)
      markers.set(id, marker(item))
    }
    const removed = pending.splice(index, removedCount ?? 0, ...inserted)
    const destination = event.seq < end.seq ? withdrawn : claimed
    destination.push(...removed.map(item => item.source.rpcId))
  }
  assert.deepEqual([...markers.values()], ['CTX-queue1', 'CTX-withdraw1', 'CTX-queue1', 'CTX-queue2'])
  const [first, cancelled, second, last] = markers.keys()
  assert.deepEqual(pending, [])
  assert.deepEqual(withdrawn, [cancelled])
  assert.deepEqual(claimed, [first, second, last])
  const sent = events('user/message').filter(row => markers.has(row.data.source?.rpcId))
  assert.ok(sent.every(row => row.seq > end.seq && row.data.source.kind === 'user'))
  assert.deepEqual(sent.map(row => row.data.source.rpcId), claimed)
  assert.deepEqual(sent.map(row => marker(row.data)), claimed.map(id => markers.get(id)))
  return { rebuilds: 1, checkpoints: 1, enqueued: markers.size, withdrawn: withdrawn.length,
    delivered: sent.length, pending: pending.length, inOrder: true }
}
