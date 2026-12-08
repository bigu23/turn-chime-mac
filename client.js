/**
 * turn-chime — client half.
 *
 * The row's settings page in Settings → Plugins. Every field maps to a volatile
 * field of the plugin Config, so saving takes effect on the next chime without
 * restarting the plugin row.
 */
window.__ModuleLoader__.load({
  id: '@local/turn-chime',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Package name, and the Host entry id whose volatile Config this form edits. */
    const PACKAGE = '@local/turn-chime'
    const ROW_ID = 'turn-chime'
    /**
     * The settings service may serve the Config under the plugin row id or the
     * composed entry id, depending on how the bundle is installed. Accept both
     * and use whichever one is actually writable.
     */
    const CANDIDATE_NAMESPACES = [ROW_ID, 'include:turn-chime']
    /** Key the Plugins page looks up for this row's configuration page. */
    const KEY = `${PACKAGE}#${ROW_ID}`

    /** The client context captured in apply, so the page can fetch its own form. */
    let pluginContext = null

    /**
     * The page may render with a Host-provided form (the row page passes one)
     * or without (the bundle's config section passes none). In the second case
     * read the volatile Config form directly from the settings service.
     */
    function usePageForm(external) {
      const [, bump] = React.useState(0)
      const controllers = external === undefined && pluginContext !== null
        ? CANDIDATE_NAMESPACES.map((namespace) => {
          try {
            const form = pluginContext.configForms.get(namespace)
            return form !== null && typeof form === 'object' && typeof form.getSnapshot === 'function' ? form : null
          } catch {
            return null
          }
        }).filter(Boolean)
        : null
      React.useEffect(() => {
        if (controllers === null) return undefined
        const offs = controllers.map((controller) => controller.subscribe(() => bump((n) => n + 1)))
        return () => { for (const off of offs) off() }
      }, [external, pluginContext])
      if (external !== undefined) return external
      if (controllers === null || controllers.length === 0) return undefined
      let best = controllers[0]
      let bestScore = -1
      for (const controller of controllers) {
        const snapshot = controller.getSnapshot()
        const score = snapshot.status === 'ready' && snapshot.writable === true
          ? 3
          : snapshot.status === 'loading' ? 2 : 1
        if (score > bestScore) {
          best = controller
          bestScore = score
        }
      }
      return {
        state: best.getSnapshot(),
        mutate: (ops, revision) => best.mutate(ops, revision),
      }
    }

    const DEFAULTS = {
      enabled: true,
      sound: 'Glass',
      volume: 0.7,
      playOnStart: false,
      startSound: 'Pop',
      playOnError: true,
      errorSound: 'Basso',
      cooldownMs: 1500,
    }

    const SOUNDS = [
      'Basso', 'Blow', 'Bottle', 'Frog', 'Funk', 'Glass', 'Hero',
      'Morse', 'Ping', 'Pop', 'Purr', 'Sosumi', 'Submarine', 'Tink',
    ]

    const CHINESE = typeof navigator !== 'undefined' && /^zh/i.test(navigator.language)
    const TEXT = CHINESE ? {
      heading: '提示音设置',
      summary: '完成提示音 · 声音、音量与最小间隔可调',
      intro: '直接在这里勾选或拖动，点「保存」后下一声提示音就使用新设置。',
      enabled: '启用提示音',
      sound: '完成音',
      volume: '音量',
      playOnStart: '对话开始时也响',
      startSound: '开始音',
      playOnError: '出错时响不同提示音',
      errorSound: '出错音',
      cooldown: '最小间隔',
      cooldownHint: (value) => `毫秒；合并连续多个回合（当前 ${value} ms）`,
      save: '保存',
      saving: '保存中…',
      reset: '恢复默认值',
      saved: '已保存，下一次提示音立即生效',
      preview: '试听',
      previewing: '播放中…',
      previewFailed: '试听失败：宿主没有播放这个声音',
      rejected: '保存未生效：宿主拒绝了本次修改，请刷新后重试',
      loading: '正在加载设置…',
      missing: '该行没有配置表单：请确认「完成提示音」已启用，然后重新加载页面。',
      readOnly: '当前配置无法在界面中修改（宿主未提供可写表单）。',
      footer: '声音来自 macOS 自带音效；子代理会话、主动中止或被拦下的回合不会响。',
    } : {
      heading: 'Chime settings',
      summary: 'Chime · sound, volume and minimum gap',
      intro: 'Tick or drag below, then press Save — the next chime uses the new settings.',
      enabled: 'Enable chime',
      sound: 'Finish sound',
      volume: 'Volume',
      playOnStart: 'Also chime at turn start',
      startSound: 'Start sound',
      playOnError: 'Different sound on error',
      errorSound: 'Error sound',
      cooldown: 'Minimum gap',
      cooldownHint: (value) => `milliseconds; merges consecutive turns (now ${value} ms)`,
      save: 'Save',
      saving: 'Saving…',
      reset: 'Restore defaults',
      saved: 'Saved — the next chime uses the new values',
      preview: 'Preview',
      previewing: 'Playing…',
      previewFailed: 'Preview failed: the host could not play this sound',
      rejected: 'Not saved: the host rejected this change. Refresh and try again.',
      loading: 'Loading settings…',
      missing: 'This row has no configuration form. Check that Turn Chime is enabled, then reload the page.',
      readOnly: 'These settings cannot be edited here (the host did not provide a writable form).',
      footer: 'Sounds come from the macOS system library. Subagent turns, turns you abort, and blocked turns stay silent.',
    }

    const css = {
      intro: { margin: '0 0 4px', fontSize: 13, opacity: 0.72 },
      row: {
        display: 'grid',
        gridTemplateColumns: '180px minmax(0, 1fr)',
        alignItems: 'center',
        gap: 12,
        padding: '10px 0',
        borderTop: '1px solid color-mix(in srgb, currentColor 10%, transparent)',
      },
      label: { fontSize: 13 },
      control: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 },
      controlWrap: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 },
      input: {
        boxSizing: 'border-box',
        font: 'inherit',
        color: 'inherit',
        background: 'transparent',
        border: '1px solid color-mix(in srgb, currentColor 22%, transparent)',
        borderRadius: 8,
        padding: '6px 10px',
        width: 180,
        minWidth: 0,
      },
      checkbox: { width: 16, height: 16, margin: 0, accentColor: 'currentColor' },
      range: { width: 180, accentColor: 'currentColor' },
      hint: { fontSize: 12, opacity: 0.6 },
      actions: { display: 'flex', alignItems: 'center', gap: 10, paddingTop: 14 },
      primary: {
        font: 'inherit',
        fontSize: 13,
        color: 'inherit',
        background: 'color-mix(in srgb, currentColor 14%, transparent)',
        border: '1px solid color-mix(in srgb, currentColor 22%, transparent)',
        borderRadius: 8,
        padding: '7px 14px',
        cursor: 'pointer',
      },
      secondary: {
        font: 'inherit',
        fontSize: 12,
        color: 'inherit',
        background: 'transparent',
        border: '1px solid color-mix(in srgb, currentColor 22%, transparent)',
        borderRadius: 8,
        padding: '6px 10px',
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      },
      status: { fontSize: 12, opacity: 0.72 },
      statusError: { fontSize: 12, color: '#e5484d' },
      note: { fontSize: 13, opacity: 0.72 },
      heading: { margin: '0 0 2px', fontSize: 15, fontWeight: 600 },
    }

    /** Effective value: host value, then the local draft while editing. */
    function effective(value, draft, key) {
      if (draft !== null && typeof draft === 'object' && Object.hasOwn(draft, key)) return draft[key]
      if (value !== null && typeof value === 'object' && Object.hasOwn(value, key)) return value[key]
      return DEFAULTS[key]
    }

    function Field({ label, children, hint }) {
      return h('div', { style: css.row },
        h('div', { style: css.label }, label),
        h('div', { style: css.controlWrap },
          h('div', { style: css.control }, children),
          hint === undefined ? null : h('div', { style: css.hint }, hint)),
      )
    }

    function SoundSelect({ value, disabled, label, onChange }) {
      const current = typeof value === 'string' ? value : DEFAULTS.sound
      const options = SOUNDS.includes(current) ? SOUNDS : [current, ...SOUNDS]
      return h('select', {
        value: current,
        disabled,
        style: css.input,
        'aria-label': label,
        onChange: (event) => { onChange(event.target.value) },
      }, options.map((sound) => h('option', { key: sound, value: sound }, sound)))
    }

    function PreviewButton({ label, disabled, busy, onClick }) {
      return h('button', {
        type: 'button',
        style: css.secondary,
        disabled: disabled || busy,
        'aria-label': `${TEXT.preview} ${label}`,
        onClick,
      }, busy ? TEXT.previewing : TEXT.preview)
    }

    function TurnChimeSettings(props) {
      const [draft, setDraft] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [status, setStatus] = React.useState(null)
      const [previewing, setPreviewing] = React.useState(null)
      const form = usePageForm(props.form)

      if (props.view === 'summary') {
        return h('span', {}, TEXT.summary)
      }
      if (form === undefined) {
        return h('p', { style: css.note }, TEXT.missing)
      }
      const state = form.state
      if (state.status === 'loading') {
        return h('p', { style: css.note }, TEXT.loading)
      }
      if (state.status === 'unavailable' || state.writable !== true) {
        return h('p', { style: css.note }, TEXT.readOnly)
      }

      const resolveDraft = (value) => {
        const merged = {}
        for (const key of Object.keys(DEFAULTS)) {
          if (value !== null && typeof value === 'object' && Object.hasOwn(value, key)) merged[key] = value[key]
        }
        return merged
      }

      const update = (key, value) => {
        setStatus(null)
        setDraft((previous) => ({ ...resolveDraft(state.value), ...previous, [key]: value }))
      }

      const enabled = effective(state.value, draft, 'enabled') !== false
      const playOnStart = effective(state.value, draft, 'playOnStart') === true
      const playOnError = effective(state.value, draft, 'playOnError') !== false
      const volume = Number(effective(state.value, draft, 'volume'))
      const cooldownMs = Number(effective(state.value, draft, 'cooldownMs'))

      const dirty = draft !== null && Object.keys(draft).length > 0

      const preview = async (kind) => {
        if (previewing !== null) return
        setPreviewing(kind)
        setStatus(null)
        try {
          const url = new URL('/turn-chime/preview', window.location.href)
          url.searchParams.set('sound', String(
            kind === 'start' ? effective(state.value, draft, 'startSound')
              : kind === 'error' ? effective(state.value, draft, 'errorSound')
                : effective(state.value, draft, 'sound'),
          ))
          url.searchParams.set('volume', String(Number.isFinite(volume) ? volume : DEFAULTS.volume))
          const response = await fetch(url, { method: 'GET' })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          // Let the button read "playing" while the short sound finishes.
          await new Promise((resolve) => { setTimeout(resolve, 500) })
        } catch {
          setStatus({ ok: false, text: TEXT.previewFailed })
        } finally {
          setPreviewing(null)
        }
      }

      const save = async () => {
        if (!dirty || busy) return
        setBusy(true)
        setStatus(null)
        try {
          const ops = Object.entries(draft).map(([key, value]) => ({ op: 'set', path: [key], value }))
          const accepted = await form.mutate(ops, state.revision)
          if (accepted === false) {
            setStatus({ ok: false, text: TEXT.rejected })
            return
          }
          setDraft(null)
          setStatus({ ok: true, text: TEXT.saved })
        } catch (error) {
          setStatus({ ok: false, text: error instanceof Error ? error.message : String(error) })
        } finally {
          setBusy(false)
        }
      }

      const reset = () => {
        setStatus(null)
        setDraft({ ...DEFAULTS })
      }

      return h('div', {},
        h('h4', { style: css.heading }, TEXT.heading),
        h('p', { style: css.intro }, TEXT.intro),
        h(Field, { label: TEXT.enabled },
          h('input', {
            type: 'checkbox',
            checked: enabled,
            style: css.checkbox,
            'aria-label': TEXT.enabled,
            onChange: (event) => { update('enabled', event.target.checked) },
          })),
        h(Field, { label: TEXT.sound },
          h(SoundSelect, {
            value: effective(state.value, draft, 'sound'),
            disabled: !enabled,
            label: TEXT.sound,
            onChange: (value) => { update('sound', value) },
          }),
          h(PreviewButton, {
            label: TEXT.sound,
            busy: previewing === 'end',
            onClick: () => { preview('end') },
          })),
        h(Field, { label: TEXT.volume, hint: Number.isFinite(volume) ? volume.toFixed(2) : String(DEFAULTS.volume) },
          h('input', {
            type: 'range',
            min: 0,
            max: 2,
            step: 0.05,
            value: Number.isFinite(volume) ? volume : DEFAULTS.volume,
            style: css.range,
            disabled: !enabled,
            'aria-label': TEXT.volume,
            onChange: (event) => { update('volume', Number(event.target.value)) },
          })),
        h(Field, { label: TEXT.playOnStart },
          h('input', {
            type: 'checkbox',
            checked: playOnStart,
            style: css.checkbox,
            disabled: !enabled,
            'aria-label': TEXT.playOnStart,
            onChange: (event) => { update('playOnStart', event.target.checked) },
          })),
        h(Field, { label: TEXT.startSound },
          h(SoundSelect, {
            value: effective(state.value, draft, 'startSound'),
            disabled: !enabled || !playOnStart,
            label: TEXT.startSound,
            onChange: (value) => { update('startSound', value) },
          }),
          h(PreviewButton, {
            label: TEXT.startSound,
            disabled: !playOnStart,
            busy: previewing === 'start',
            onClick: () => { preview('start') },
          })),
        h(Field, { label: TEXT.playOnError },
          h('input', {
            type: 'checkbox',
            checked: playOnError,
            style: css.checkbox,
            disabled: !enabled,
            'aria-label': TEXT.playOnError,
            onChange: (event) => { update('playOnError', event.target.checked) },
          })),
        h(Field, { label: TEXT.errorSound },
          h(SoundSelect, {
            value: effective(state.value, draft, 'errorSound'),
            disabled: !enabled || !playOnError,
            label: TEXT.errorSound,
            onChange: (value) => { update('errorSound', value) },
          }),
          h(PreviewButton, {
            label: TEXT.errorSound,
            disabled: !playOnError,
            busy: previewing === 'error',
            onClick: () => { preview('error') },
          })),
        h(Field, {
          label: TEXT.cooldown,
          hint: TEXT.cooldownHint(Number.isFinite(cooldownMs) ? cooldownMs : DEFAULTS.cooldownMs),
        },
          h('input', {
            type: 'number',
            min: 0,
            max: 60000,
            step: 100,
            value: Number.isFinite(cooldownMs) ? cooldownMs : DEFAULTS.cooldownMs,
            style: css.input,
            disabled: !enabled,
            'aria-label': TEXT.cooldown,
            onChange: (event) => {
              const next = Number(event.target.value)
              update('cooldownMs', Number.isFinite(next) ? Math.min(60000, Math.max(0, next)) : 0)
            },
          })),
        h('div', { style: css.actions },
          h('button', {
            type: 'button',
            style: !dirty || busy ? { ...css.primary, opacity: 0.45, cursor: 'default' } : css.primary,
            disabled: !dirty || busy,
            onClick: save,
          }, busy ? TEXT.saving : TEXT.save),
          h('button', {
            type: 'button',
            style: css.primary,
            disabled: busy,
            onClick: reset,
          }, TEXT.reset),
          status === null
            ? null
            : h('span', { role: 'status', style: status.ok ? css.status : css.statusError }, status.text),
        ),
        h('p', { style: css.hint }, TEXT.footer),
      )
    }

    return {
      inject: ['slots', 'configForms'],
      apply(ctx) {
        pluginContext = ctx
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: PACKAGE,
        }, TurnChimeSettings))
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: KEY,
        }, TurnChimeSettings))
      },
    }
  },
})
