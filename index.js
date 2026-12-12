/**
 * turn-chime — plays a short chime when a DeepSeek Harness conversation turn finishes.
 *
 * Out of the box this uses macOS system sounds through /usr/bin/afplay. On other
 * platforms set `command` to an audio player executable; the sound file is passed
 * as its last argument.
 *
 * Every setting is declared `volatile()` in {@link Config}, so the Plugins page
 * can change it while the row keeps running; values are re-read on each chime.
 *
 * @module @local/turn-chime
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { platform } from 'node:os'

export const name = 'turn-chime'

const SYSTEM_SOUND_DIR = '/System/Library/Sounds'

/**
 * How long to wait after a turn ends before chiming. A turn can end while a
 * background job it started is still running; the harness wakes the agent when
 * that job settles, so the conversation is not really over yet. Waiting a
 * moment also means a chime never lands while the reply is still being painted,
 * and a follow-up turn (queued input, job wake-up) cancels it entirely.
 */
const SETTLE_MS = 800

/** macOS system sounds offered by the settings form. */
export const SOUNDS = [
  'Basso', 'Blow', 'Bottle', 'Frog', 'Funk', 'Glass', 'Hero',
  'Morse', 'Ping', 'Pop', 'Purr', 'Sosumi', 'Submarine', 'Tink',
]

export const defaults = {
  /** Turn the chime off without disabling the plugin row. */
  enabled: true,
  /** macOS system sound name (without .aiff) or an absolute file path. */
  sound: 'Glass',
  /** Playback volume, 0–2. Only used by afplay. */
  volume: 0.7,
  /** Also play a sound when a turn starts. */
  playOnStart: false,
  /** Sound for playOnStart. */
  startSound: 'Pop',
  /** Play a distinct sound when a turn ends with an error. */
  playOnError: true,
  /** Sound for failed turns. */
  errorSound: 'Basso',
  /** Minimum gap between two chimes, in milliseconds. */
  cooldownMs: 1500,
  /** Audio player executable; defaults to afplay on macOS and nothing elsewhere. */
  command: null,
  /** Log playback decisions to the DSH console. */
  debug: false,
}

/**
 * Where the settings form stores what the user saves. This is the source of
 * truth for every editable field; the Cordis row config only fills fields the
 * user has not overridden, and {@link defaults} covers the rest. Keeping the
 * store in this plugin means the form works even when the host decides not to
 * project the row's Config schema.
 */
const SETTINGS_FILE = join(homedir(), '.dsh', 'turn-chime.json')

/** Fields the settings form may write; `command` and `debug` stay patch-only. */
export const EDITABLE_KEYS = [
  'enabled', 'sound', 'volume', 'playOnStart', 'startSound', 'playOnError', 'errorSound', 'cooldownMs',
]

/** Read the saved settings; anything unreadable counts as "no overrides". */
export function readSettingsFile(file = SETTINGS_FILE) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Validate a partial settings patch. Returns `{ ok: true, value }` with the
 * normalized fields, or `{ ok: false, error }` for the route to report.
 */
export function sanitizeSettings(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'settings must be a JSON object' }
  }
  const value = {}
  for (const key of EDITABLE_KEYS) {
    if (!Object.hasOwn(input, key)) continue
    const candidate = input[key]
    switch (key) {
      case 'enabled':
      case 'playOnStart':
      case 'playOnError':
        if (typeof candidate !== 'boolean') return { ok: false, error: `${key} must be a boolean` }
        value[key] = candidate
        break
      case 'volume': {
        const volume = Number(candidate)
        if (!Number.isFinite(volume) || volume < 0 || volume > 2) {
          return { ok: false, error: 'volume must be a number between 0 and 2' }
        }
        value.volume = Math.round(volume * 100) / 100
        break
      }
      case 'cooldownMs': {
        const cooldown = Number(candidate)
        if (!Number.isFinite(cooldown) || cooldown < 0 || cooldown > 60000) {
          return { ok: false, error: 'cooldownMs must be a number between 0 and 60000' }
        }
        value.cooldownMs = Math.round(cooldown)
        break
      }
      default: {
        if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > 512) {
          return { ok: false, error: `${key} must be a non-empty string (max 512 characters)` }
        }
        if (!SOUNDS.includes(candidate) && !candidate.startsWith('/')) {
          return { ok: false, error: `unknown sound: ${candidate}` }
        }
        value[key] = candidate
      }
    }
  }
  if (Object.keys(value).length === 0) return { ok: false, error: 'no editable field in request' }
  return { ok: true, value }
}

/** Merge a validated patch into the store and write it atomically. */
export function writeSettingsFile(patch, file = SETTINGS_FILE) {
  const merged = { ...readSettingsFile(file), ...patch }
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.tmp-${process.pid}`
  writeFileSync(temporary, `${JSON.stringify(merged, null, 2)}\n`, 'utf8')
  renameSync(temporary, file)
  return merged
}

/**
 * Load the schemastery that the running DSH installs. A local linked bundle has
 * no `node_modules` of its own, so resolve from the profile (or the installed
 * harness) instead of this file's directory.
 */
function loadSchemastery() {
  const anchors = [
    process.env.DSH_PROFILE_DIR,
    process.env.DSH_INSTALL_DIR,
    join(homedir(), '.dsh', 'profiles', process.env.DSH_PROFILE ?? 'desktop'),
  ].filter((anchor) => typeof anchor === 'string' && anchor.length > 0)

  for (const anchor of anchors) {
    try {
      return createRequire(join(anchor, 'package.json'))('@deepseek-ai/schemastery')
    } catch {
      // Try the next anchor; a missing schema only loses the settings form.
    }
  }
  return undefined
}

const schema = loadSchemastery()

/**
 * Settings schema for the Plugins page. It is still exported when the harness
 * schemastery resolves, but the settings form no longer depends on it: the form
 * reads and writes {@link SETTINGS_FILE} through the routes below, so it works
 * the same whether or not the host projects a config schema for this row.
 */

export const Config = schema === undefined
  ? undefined
  : schema.object({
    enabled: schema.boolean().default(defaults.enabled).volatile().description('启用完成提示音'),
    sound: schema.string().default(defaults.sound).volatile().description('完成时播放的 macOS 系统音，或以 / 开头的音频文件路径'),
    volume: schema.number().default(defaults.volume).volatile().description('播放音量，0–2，仅 afplay 生效'),
    playOnStart: schema.boolean().default(defaults.playOnStart).volatile().description('对话开始时也播放提示音'),
    startSound: schema.string().default(defaults.startSound).volatile().description('开始提示音'),
    playOnError: schema.boolean().default(defaults.playOnError).volatile().description('出错时播放不同的提示音'),
    errorSound: schema.string().default(defaults.errorSound).volatile().description('出错提示音'),
    cooldownMs: schema.number().min(0).max(60000).default(defaults.cooldownMs).volatile().description('两次提示音的最小间隔（毫秒，上限 60000）'),
  }).description('对话完成提示音')

function defaultCommand() {
  return platform() === 'darwin' ? 'afplay' : null
}

function resolveSoundPath(sound) {
  if (typeof sound !== 'string' || sound.length === 0) return null
  if (sound.startsWith('/')) return sound
  return join(SYSTEM_SOUND_DIR, `${sound}.aiff`)
}

function reasonKind(reason) {
  if (typeof reason === 'string') return reason
  return reason && typeof reason === 'object' ? reason.kind : undefined
}

/** Unwrap a volatile config value; plain values are returned unchanged. */
function unwrap(value) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    try {
      return value.get()
    } catch {
      return undefined
    }
  }
  return value
}

/**
 * Create a self-contained chime controller. Kept separate from {@link apply} so the
 * behaviour can be unit-tested without a live DSH context.
 */
export function createTurnChime(config = {}, deps = {}) {
  const spawnFn = deps.spawn ?? spawn
  const fileExists = deps.existsSync ?? existsSync
  const now = deps.now ?? Date.now
  const setTimer = deps.setTimeout ?? setTimeout
  const clearTimer = deps.clearTimeout ?? clearTimeout
  const settleMs = Number.isFinite(deps.settleMs) ? deps.settleMs : SETTLE_MS
  const readSettings = deps.readSettings ?? readSettingsFile
  /** Saved overrides from the settings form; re-read when the form saves. */
  let saved = readSettings()

  /** Background jobs still running per session; a turn that ends under one of
   *  them is not the end of the conversation. */
  const jobs = new Map()
  /** Pending chimes per session, cancelled when a new turn starts. */
  const pending = new Map()

  const sessionId = (session) => session?.header?.id

  /**
   * Track job lifecycle events. Returns true when the event was a job event.
   * Sessions are filtered by the job's owner, which is the session id, because
   * the listener receives events from every session.
   */
  function trackJob(session, event) {
    if (event.type !== 'job/registered' && event.type !== 'job/settled') return false
    const data = event.data ?? {}
    const owner = typeof data.owner === 'string' && data.owner.length > 0 ? data.owner : sessionId(session)
    if (!owner) return true
    if (event.type === 'job/registered') {
      let running = jobs.get(owner)
      if (!running) {
        running = new Map()
        jobs.set(owner, running)
      }
      running.set(data.jobId ?? `job-${running.size}`, data.startedAt ?? now())
    } else {
      const running = jobs.get(owner)
      if (running) {
        running.delete(data.jobId)
        if (running.size === 0) jobs.delete(owner)
      }
    }
    return true
  }

  function outstanding(owner) {
    return owner ? jobs.get(owner)?.size ?? 0 : 0
  }

  function cancelPending(owner) {
    if (!owner) return
    const timer = pending.get(owner)
    if (timer !== undefined) {
      clearTimer(timer)
      pending.delete(owner)
    }
  }

  function schedule(kind, owner) {
    cancelPending(owner)
    if (settleMs <= 0) {
      play(kind)
      return
    }
    const timer = setTimer(() => {
      pending.delete(owner)
      play(kind)
    }, settleMs)
    pending.set(owner, timer)
    log(`scheduled ${kind} chime in ${settleMs}ms for ${owner}`)
  }

  /** Read a setting live: saved form values win over row config and defaults. */
  function get(key) {
    const overridden = unwrap(saved?.[key])
    if (overridden !== undefined) return overridden
    const value = unwrap(config?.[key])
    return value === undefined ? defaults[key] : value
  }

  const log = deps.log ?? ((line) => {
    if (get('debug')) console.log(`[turn-chime] ${line}`)
  })

  let lastPlayedAt = -Infinity
  let current = null

  /**
   * Spawn the configured player for one sound file. Shared by turn chimes and
   * the settings-page preview button; the preview ignores `enabled` and the
   * cooldown because the user pressed a button on purpose.
   */
  function playSound(wanted, volume, kind) {
    const command = get('command') ?? defaultCommand()
    if (!command) {
      log(`no audio command for platform "${platform()}", skipped ${kind}`)
      return false
    }

    const soundPath = resolveSoundPath(wanted)
    if (!soundPath) {
      log(`no sound configured for ${kind}`)
      return false
    }
    if (!fileExists(soundPath)) {
      log(`sound file not found: ${soundPath}`)
      return false
    }

    const level = Math.min(2, Math.max(0, Number(volume)))
    const args = []
    if (platform() === 'darwin' && command === 'afplay') {
      args.push('-v', String(Number.isFinite(level) ? level : defaults.volume))
    }
    args.push(soundPath)

    try {
      const child = spawnFn(command, args, { stdio: 'ignore' })
      current = child
      if (child && typeof child.on === 'function') {
        child.on('error', (error) => {
          current = null
          log(`sound failed: ${error?.message ?? error}`)
        })
        child.on('exit', () => {
          current = null
        })
      }
      log(`played "${wanted}" (${soundPath}) for ${kind}`)
      return true
    } catch (error) {
      log(`sound failed: ${error?.message ?? error}`)
      return false
    }
  }

  function play(kind) {
    if (get('enabled') === false) return false

    const at = now()
    const cooldown = Number(get('cooldownMs'))
    if (at - lastPlayedAt < (Number.isFinite(cooldown) ? cooldown : defaults.cooldownMs)) return false

    const wanted = kind === 'start' ? get('startSound') : kind === 'error' ? get('errorSound') : get('sound')
    lastPlayedAt = at
    return playSound(wanted, get('volume'), kind)
  }

  /** Settings-page preview: play the given sound at the given volume now. */
  function preview(wanted, volume) {
    return playSound(wanted, volume, 'preview')
  }

  function handle(session, event) {
    if (!event || typeof event.type !== 'string') return
    // Job lifecycle is tracked for every session, including subagents.
    if (trackJob(session, event)) return

    const id = sessionId(session)
    if (event.type === 'session/disposed') {
      if (id) {
        jobs.delete(id)
        cancelPending(id)
      }
      return
    }
    // Child sessions of a subagent / agent team stay silent; only the
    // conversation the user is looking at should chime.
    if (session?.header?.origin === 'subagent') return

    if (event.type === 'turn/start') {
      // A new turn means the previous one did not really end the conversation
      // (queued input, job wake-up, steering): drop the pending chime.
      cancelPending(id)
      if (get('playOnStart')) play('start')
      return
    }
    if (event.type !== 'turn/end') return

    const kind = reasonKind(event.data?.reason)
    const wantsSound = kind === 'completed' || kind === 'max-tokens' || (kind === 'error' && get('playOnError'))
    if (!wantsSound) return

    // The agent wakes up when a background job finishes and keeps working, so
    // this turn boundary is not the end of the conversation.
    if (outstanding(id) > 0) {
      log(`skipped: ${outstanding(id)} background job(s) still running for ${id}`)
      return
    }

    schedule(kind === 'error' ? 'error' : 'end', id)
    // 'aborted' (user pressed stop), 'blocked', 'interrupted' and 'forked'
    // stay silent on purpose.
  }

  /** Snapshot of the effective settings. */
  function options() {
    return Object.fromEntries(Object.keys(defaults).map((key) => [key, get(key)]))
  }

  /** Re-read saved overrides; the settings route calls this after a write. */
  function refresh() {
    saved = readSettings()
    return options()
  }

  return {
    get options() {
      return options()
    },
    handle,
    play,
    preview,
    refresh,
    get current() {
      return current
    },
    get lastPlayedAt() {
      return lastPlayedAt
    },
  }
}

/** The routes bypass the web auth gate, so refuse obvious cross-site calls. */
function headerOf(request, name) {
  const headers = request?.headers
  if (!headers) return null
  if (typeof headers.get === 'function') return headers.get(name)
  return headers[name] ?? headers[name.toLowerCase()] ?? null
}

function crossSite(request) {
  const site = headerOf(request, 'sec-fetch-site')
  return site !== null && site !== 'same-origin' && site !== 'same-site' && site !== 'none'
}

/**
 * Parse the preview button's request and play one sound through the Host.
 * The browser cannot play a `file://` URL, so the settings page asks the Host
 * to run the same player the chime would run.
 */
async function handlePreview(chime, request) {
  if (crossSite(request)) {
    return new Response('forbidden', { status: 403 })
  }
  let url
  try {
    url = new URL(request.url)
  } catch {
    return new Response('bad request', { status: 400 })
  }
  const sound = url.searchParams.get('sound') ?? ''
  const volume = Number(url.searchParams.get('volume') ?? '0.7')
  const allowed = SOUNDS.includes(sound) || sound.startsWith('/')
  if (!allowed || sound.length > 512 || !Number.isFinite(volume)) {
    return new Response('invalid sound or volume', { status: 400 })
  }
  const played = chime.preview(sound, volume)
  return new Response(null, { status: played ? 204 : 503 })
}

/** Read and write the settings form's store over the same-origin route. */
function sendJson(response, status, body) {
  const text = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  response.end(text)
}

async function handleConfig(chime, request, response) {
  if (crossSite(request)) {
    response.writeHead(403)
    response.end('forbidden')
    return
  }
  if (request.method === 'GET') {
    sendJson(response, 200, { ok: true, config: chime.options })
    return
  }
  if (request.method !== 'POST') {
    response.writeHead(405, { allow: 'GET, POST' })
    response.end()
    return
  }
  const contentType = request.headers['content-type'] ?? ''
  if (!/^application\/json\b/i.test(contentType)) {
    sendJson(response, 400, { ok: false, error: 'content-type must be application/json' })
    return
  }
  const chunks = []
  let size = 0
  try {
    for await (const chunk of request) {
      size += chunk.length
      if (size > 16_384) {
        sendJson(response, 413, { ok: false, error: 'request body too large' })
        return
      }
      chunks.push(chunk)
    }
  } catch {
    sendJson(response, 400, { ok: false, error: 'could not read request body' })
    return
  }
  let parsed
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    sendJson(response, 400, { ok: false, error: 'body is not valid JSON' })
    return
  }
  const result = sanitizeSettings(parsed)
  if (!result.ok) {
    sendJson(response, 400, result)
    return
  }
  try {
    writeSettingsFile(result.value)
  } catch (error) {
    sendJson(response, 500, { ok: false, error: `could not save settings: ${error?.message ?? error}` })
    return
  }
  sendJson(response, 200, { ok: true, config: chime.refresh() })
}

/** Bundle entry point: DSH calls this once the plugin row is loaded. */
export function apply(ctx, config = {}, deps = {}) {
  const chime = createTurnChime(config, deps)
  ctx.on('session/event', (session, event) => {
    try {
      chime.handle(session, event)
    } catch (error) {
      // A broken sound must never interfere with a conversation.
      if (chime.options.debug) console.log(`[turn-chime] listener failed: ${error?.stack ?? error}`)
    }
  })

  // The web server may still be loading when this plugin is applied during a
  // cold boot, so wait for the service instead of probing once and giving up.
  ctx.inject(['webServer'], (webCtx) => {
    // Same-origin endpoints for the settings form: preview one sound, and
    // read/save the settings store this plugin owns.
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/turn-chime/preview',
      resource: (request) => handlePreview(chime, request),
    }))
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/turn-chime/config',
      handler: (request, response) => handleConfig(chime, request, response),
    }))
  })
}
