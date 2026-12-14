import assert from 'node:assert/strict'

// Only advance the mocked idle deadline. The JSON store uses real I/O and
// failures can be visible in the UI before the final record has been saved.
export async function settleIdleAttempt(t, ctx, agent, delay) {
  const manager = ctx.contextManager
  const store = manager.idleStore
  const scheduled = manager.idleStatus(agent.id)
  assert.equal(scheduled.status, 'scheduled', scheduled.reasonCode)
  const settle = store.settle.bind(store)
  const outcome = Promise.withResolvers()
  const observer = t.mock.method(store, 'settle', (...args) => {
    const write = settle(...args)
    if (args[0].sessionId === agent.id) write.then(outcome.resolve, outcome.reject)
    return write
  })
  try {
    t.mock.timers.tick(delay)
    const record = await outcome.promise
    assert.equal(record?.sessionId, agent.id)
    assert.ok(record.attemptId, 'expected a claimed idle attempt')
    assert.equal(manager.idleStatus(agent.id).status, record.status)
    return record
  } finally {
    observer.mock.restore()
  }
}
