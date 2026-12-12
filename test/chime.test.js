import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  apply, createTurnChime, readSettingsFile, sanitizeSettings, writeSettingsFile,
} from '../index.js'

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
    // Never read the real user store from unit tests.
    readSettings: () => ({}),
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
    inject: () => {},
    effect: (fn) => fn(),
  }
  apply(ctx, { debug: true })
  assert.equal(listeners.length, 1)
  assert.equal(listeners[0].name, 'session/event')
  // The listener must not throw for a malformed payload.
  assert.doesNotThrow(() => listeners[0].listener(mainSession, { type: 'turn/end' }))
  assert.doesNotThrow(() => listeners[0].listener(undefined, undefined))
})

test('apply waits for the web server instead of giving up when it is not ready yet', () => {
  const routes = []
  let whenReady
  const ctx = {
    on: () => {},
    get: () => undefined,
    inject: (deps, callback) => { whenReady = callback },
    effect: (fn) => fn(),
  }
  apply(ctx, {}, { readSettings: () => ({}) })
  assert.equal(routes.length, 0)
  whenReady({
    webServer: { register: (route) => { routes.push(route); return () => {} } },
    effect: (fn) => fn(),
  })
  assert.equal(routes.length, 2)
  assert.ok(routes.some((route) => route.path === '/turn-chime/config'))
})

test('apply registers the preview route and it validates its input', async () => {
  const routes = []
  const ctx = {
    on: () => {},
    get: (name) => (name === 'webServer' ? {
      register: (route) => { routes.push(route); return () => {} },
    } : undefined),
    inject: (deps, callback) => callback({ webServer: ctx.get('webServer'), effect: ctx.effect }),
    effect: (fn) => fn(),
  }
  apply(ctx, { command: '/opt/bin/play' }, { readSettings: () => ({}) })
  assert.equal(routes.length, 2)
  const preview = routes.find((route) => route.path === '/turn-chime/preview')
  assert.equal(preview.kind, 'exact')

  const ok = await preview.resource(new Request('http://127.0.0.1/turn-chime/preview?sound=Glass&volume=0.5'))
  assert.equal(ok.status, 204)

  const bad = await preview.resource(new Request('http://127.0.0.1/turn-chime/preview?sound=../../evil&volume=0.5'))
  assert.equal(bad.status, 400)
})

test('the config route reports the effective settings and refuses cross-site calls', async () => {
  const routes = []
  const ctx = {
    on: () => {},
    get: (name) => (name === 'webServer' ? {
      register: (route) => { routes.push(route); return () => {} },
    } : undefined),
    inject: (deps, callback) => callback({ webServer: ctx.get('webServer'), effect: ctx.effect }),
    effect: (fn) => fn(),
  }
  apply(ctx, { sound: 'Hero' }, { readSettings: () => ({}) })
  const route = routes.find((candidate) => candidate.path === '/turn-chime/config')
  assert.ok(route)
  assert.equal(typeof route.handler, 'function')

  const fakeResponse = () => ({
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers ?? {}) },
    end(body) { this.body = body ?? '' },
  })
  const fakeRequest = (method, headers = {}, body = '') => ({
    method,
    headers,
    async *[Symbol.asyncIterator]() { if (body.length > 0) yield Buffer.from(body) },
  })

  const got = fakeResponse()
  await route.handler(fakeRequest('GET'), got)
  assert.equal(got.status, 200)
  const body = JSON.parse(got.body)
  assert.equal(body.ok, true)
  assert.equal(body.config.sound, 'Hero')

  const forbidden = fakeResponse()
  await route.handler(fakeRequest('GET', { 'sec-fetch-site': 'cross-site' }), forbidden)
  assert.equal(forbidden.status, 403)

  const wrongType = fakeResponse()
  await route.handler(fakeRequest('POST', { 'content-type': 'text/plain' }, '{}'), wrongType)
  assert.equal(wrongType.status, 400)

  const badJson = fakeResponse()
  await route.handler(fakeRequest('POST', { 'content-type': 'application/json' }, '{nope'), badJson)
  assert.equal(badJson.status, 400)
})

test('sanitizeSettings accepts editable fields and rejects junk', () => {
  const good = sanitizeSettings({ sound: 'Ping', volume: 1.234, cooldownMs: 2000.6, enabled: false })
  assert.equal(good.ok, true)
  assert.deepEqual(good.value, { enabled: false, sound: 'Ping', volume: 1.23, cooldownMs: 2001 })

  assert.equal(sanitizeSettings({ sound: 'NotASound' }).ok, false)
  assert.equal(sanitizeSettings({ volume: 5 }).ok, false)
  assert.equal(sanitizeSettings({ enabled: 'yes' }).ok, false)
  assert.equal(sanitizeSettings({}).ok, false)
  assert.equal(sanitizeSettings(null).ok, false)
})

test('the settings store round-trips and merges patches', () => {
  const directory = mkdtempSync(join(tmpdir(), 'turn-chime-'))
  const file = join(directory, 'settings.json')
  try {
    assert.deepEqual(readSettingsFile(file), {})
    writeSettingsFile({ sound: 'Ping', volume: 0.5 }, file)
    writeSettingsFile({ enabled: false }, file)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
      sound: 'Ping', volume: 0.5, enabled: false,
    })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('saved settings override the row config and the defaults', () => {
  let saved = { enabled: false }
  const { controller, calls } = chimeFixture({ enabled: true, sound: 'Glass' }, {
    readSettings: () => saved,
  })
  controller.handle(mainSession, endEvent({ kind: 'completed' }))
  assert.equal(calls.length, 0)

  saved = { enabled: true, sound: 'Hero' }
  controller.refresh()
  controller.handle(mainSession, endEvent({ kind: 'completed' }))
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].args, ['-v', '0.7', '/System/Library/Sounds/Hero.aiff'])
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
