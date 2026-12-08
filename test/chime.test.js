import assert from 'node:assert/strict'
import test from 'node:test'

import { apply, createTurnChime } from '../index.js'

const GLASS = '/System/Library/Sounds/Glass.aiff'
const BASSO = '/System/Library/Sounds/Basso.aiff'
const POP = '/System/Library/Sounds/Pop.aiff'

function fakeSpawn() {
  const calls = []
  const spawn = (command, args) => {
    calls.push({ command, args })
    const handlers = {}
    const child = {
      on(event, handler) {
        handlers[event] = handler
        return child
      },
      kill() {},
    }
    setImmediate(() => handlers.exit?.(0))
    return child
  }
  return { calls, spawn }
}

function chimeFixture(config = {}, deps = {}) {
  const fake = fakeSpawn()
  const logs = []
  const controller = createTurnChime(config, {
    spawn: fake.spawn,
    existsSync: () => true,
    now: () => 1_000,
    // Run scheduled chimes immediately unless a test injects its own clock.
    setTimeout: (fn) => {
      fn()
      return 0
    },
    clearTimeout: () => {},
    log: (line) => logs.push(line),
    ...deps,
  })
  return { controller, calls: fake.calls, logs }
}

const mainSession = { header: { id: 's1' } }
const subagentSession = { header: { id: 's2', origin: 'subagent' } }
const endEvent = (reason) => ({ type: 'turn/end', data: { turn: 1, reason } })

test('a completed turn plays the completion sound', () => {
  const { controller, calls } = chimeFixture()
  controller.handle(mainSession, endEvent({ kind: 'completed' }))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, 'afplay')
  assert.deepEqual(calls[0].args, ['-v', '0.7', GLASS])
})

test('max-tokens counts as a finished turn', () => {
  const { controller, calls } = chimeFixture()
  controller.handle(mainSession, endEvent('max-tokens'))
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].args, ['-v', '0.7', GLASS])
})

test('an error plays the error sound', () => {
  const { controller, calls } = chimeFixture()
  controller.handle(mainSession, endEvent({ kind: 'error', error: { message: 'boom' } }))
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].args, ['-v', '0.7', BASSO])
})

test('playOnError:false silences failures', () => {
  const { controller, calls } = chimeFixture({ playOnError: false })
  controller.handle(mainSession, endEvent({ kind: 'error' }))
  assert.equal(calls.length, 0)
})

test('aborted, blocked, interrupted and forked turns stay silent', () => {
  const { controller, calls } = chimeFixture()
  for (const kind of ['aborted', 'blocked', 'interrupted', 'forked']) {
    controller.handle(mainSession, endEvent({ kind }))
  }
  assert.equal(calls.length, 0)
})

test('subagent sessions stay silent', () => {
  const { controller, calls } = chimeFixture()
  controller.handle(subagentSession, endEvent({ kind: 'completed' }))
  assert.equal(calls.length, 0)
})

test('turn/start only chimes when playOnStart is on', () => {
  const off = chimeFixture()
  off.controller.handle(mainSession, { type: 'turn/start', data: { turn: 1 } })
  assert.equal(off.calls.length, 0)

  const on = chimeFixture({ playOnStart: true })
  on.controller.handle(mainSession, { type: 'turn/start', data: { turn: 1 } })
  assert.equal(on.calls.length, 1)
  assert.deepEqual(on.calls[0].args, ['-v', '0.7', POP])
})

test('enabled:false stays silent', () => {
  const { controller, calls } = chimeFixture({ enabled: false })
  controller.handle(mainSession, endEvent({ kind: 'completed' }))
  assert.equal(calls.length, 0)
})

test('cooldown collapses rapid back-to-back chimes', () => {
  const { controller, calls } = chimeFixture({ cooldownMs: 1500 })
  controller.handle(mainSession, endEvent({ kind: 'completed' }))
  controller.handle(mainSession, endEvent({ kind: 'completed' }))
  assert.equal(calls.length, 1)
})

test('a missing sound file is skipped without throwing', () => {
  const { controller, calls, logs } = chimeFixture({}, { existsSync: () => false })
  controller.handle(mainSession, endEvent({ kind: 'completed' }))
  assert.equal(calls.length, 0)
  assert.match(logs.join('\n'), /sound file not found/)
})

test('a custom command appends the sound path as its last argument', () => {
  const { controller, calls } = chimeFixture({ command: '/opt/bin/play', volume: 0.2 })
  controller.handle(mainSession, endEvent({ kind: 'completed' }))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, '/opt/bin/play')
  assert.deepEqual(calls[0].args, [GLASS])
})

test('a throwing spawn is swallowed', () => {
  const { controller } = chimeFixture({}, {
    spawn: () => {
      throw new Error('no player')
    },
  })
  assert.doesNotThrow(() => controller.handle(mainSession, endEvent({ kind: 'completed' })))
})

test('preview plays even while the chime itself is disabled', () => {
  const { controller, calls } = chimeFixture({ enabled: false })
  assert.equal(controller.preview('Hero', 0.5), true)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].args, ['-v', '0.5', '/System/Library/Sounds/Hero.aiff'])
})

test('preview ignores the cooldown', () => {
  const { controller, calls } = chimeFixture()
  controller.handle(mainSession, endEvent({ kind: 'completed' }))
  controller.preview('Glass', 0.7)
  assert.equal(calls.length, 2)
})

test('apply registers a session/event listener that drives the chime', () => {
  const listeners = []
  const ctx = {
    on: (name, listener) => listeners.push({ name, listener }),
    get: () => undefined,
    effect: (fn) => fn(),
  }
  apply(ctx, { debug: true })
  assert.equal(listeners.length, 1)
  assert.equal(listeners[0].name, 'session/event')
  // The listener must not throw for a malformed payload.
  assert.doesNotThrow(() => listeners[0].listener(mainSession, { type: 'turn/end' }))
  assert.doesNotThrow(() => listeners[0].listener(undefined, undefined))
})

test('apply registers the preview route and it validates its input', async () => {
  const routes = []
  const ctx = {
    on: () => {},
    get: (name) => (name === 'webServer' ? {
      register: (route) => { routes.push(route); return () => {} },
    } : undefined),
    effect: (fn) => fn(),
  }
  apply(ctx, { command: '/opt/bin/play' })
  assert.equal(routes.length, 1)
  assert.equal(routes[0].kind, 'exact')
  assert.equal(routes[0].path, '/turn-chime/preview')

  const ok = await routes[0].resource(new Request('http://127.0.0.1/turn-chime/preview?sound=Glass&volume=0.5'))
  assert.equal(ok.status, 204)

  const bad = await routes[0].resource(new Request('http://127.0.0.1/turn-chime/preview?sound=../../evil&volume=0.5'))
  assert.equal(bad.status, 400)
})

test('a running background job keeps the chime quiet until the conversation continues', () => {
  let clock = 0
  const { controller, calls } = chimeFixture({}, { now: () => (clock += 1_000) })
  controller.handle(mainSession, { type: 'job/registered', data: { jobId: 'j1', owner: 's1' } })
  controller.handle(mainSession, endEvent({ kind: 'completed' }))
  assert.equal(calls.length, 0)

  controller.handle(mainSession, { type: 'job/settled', data: { jobId: 'j1', owner: 's1' } })
  controller.handle(mainSession, endEvent({ kind: 'completed' }))
  assert.equal(calls.length, 1)
})

test('a new turn cancels the pending chime instead of playing late', () => {
  const timers = []
  const cancelled = new Set()
  const { controller, calls } = chimeFixture({}, {
    setTimeout: (fn, ms) => {
      const ref = { fn, ms, active: true }
      timers.push(ref)
      return ref
    },
    clearTimeout: (ref) => {
      if (ref && typeof ref === 'object') {
        ref.active = false
        cancelled.add(ref)
      }
    },
  })

  controller.handle(mainSession, endEvent({ kind: 'completed' }))
  assert.equal(timers.length, 1)
  assert.equal(timers[0].ms, 800)
  assert.equal(calls.length, 0)

  controller.handle(mainSession, { type: 'turn/start', data: { turn: 2 } })
  for (const timer of timers) if (timer.active) timer.fn()
  assert.equal(calls.length, 0)
  assert.equal(cancelled.size, 1)
})

test('the chime waits for the settle window before playing', () => {
  const timers = []
  const { controller, calls } = chimeFixture({}, {
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms })
      return timers.length
    },
    clearTimeout: () => {},
  })
  controller.handle(mainSession, endEvent({ kind: 'completed' }))
  assert.equal(calls.length, 0)
  timers[0].fn()
  assert.equal(calls.length, 1)
})
