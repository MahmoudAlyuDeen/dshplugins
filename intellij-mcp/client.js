// Client half: a top-level Settings section (same shape as the figma /
// atlassian sections) for the intellij-mcp bundle. Three fields — the IDE
// launcher/app, the MCP server URL, and the IDE project root — all saved to
// the profile patch and applied live. macOS gets a Browse button for the IDE
// field (the native dialog selects the .app bundle; the plugin resolves its
// launcher via Info.plist); elsewhere fields take full paths, because the
// runtime has no file-choosing surface.
//
// Configuration read/write goes through the settings shell's configForms
// service: get(namespace) returns a ConfigForm whose snapshot is observed for
// reads and whose set(field, value) serializes writes with the host's own
// revision fence, validation, and recovery. The namespace is this plugin's
// cordis entry id (the row carrying the Config).
//
// Every ctx property accessed must be declared in `inject` — cordis guards
// undeclared service access.

window.__ModuleLoader__.load({
  id: 'intellij-mcp',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'intellij-mcp.settings';
    const NAMESPACE = 'intellij-mcp-guide';
    const FIELDS = ['idePath', 'mcpUrl', 'projectPath'];
    const DICT = {
      en: {
        sectionLabel: 'IntelliJ MCP',
        heading: 'IntelliJ MCP',
        intro: 'Points the propose_intellij_diff tool at your IDE, its MCP server, and your project. Saved to the profile patch and applied live.',
        idePath: 'IDE launcher / app path',
        mcpUrl: 'MCP server URL',
        projectPath: 'IDE project root',
        browse: 'Browse…',
        browseNote: 'Browse opens the native dialog — on macOS you can select the app bundle directly.',
        save: 'Save',
        saving: 'Saving…',
        saved: 'Saved.',
        refused: 'The host refused the write — the value was not saved.',
        notWritable: 'The host document does not accept writes right now.',
        loadError: 'The write failed:',
        unavailable: 'This plugin exposes no editable configuration namespace to the client.',
        pickFailed: 'The directory picker did not return a selection.',
        pickerUnavailable: 'The native directory picker is unavailable on this host.',
        examplesHeading: 'What to set — examples',
        exampleIdeMac: 'IDE (macOS): /Applications/Android Studio.app',
        exampleIdeWin: 'IDE (Windows): C:\\Program Files\\Android\\Android Studio\\bin\\studio64.exe',
        exampleIdeLinux: 'IDE (Linux): /opt/webstorm/bin/webstorm.sh',
        exampleMcp: 'MCP URL: http://127.0.0.1:64342/stream',
        exampleProject: 'Project root: /Users/you/StudioProjects/your-project',
      },
    };
    const S = {
      wrap: { display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 640, color: 'var(--dsw-alias-label-primary)' },
      heading: { margin: 0, fontSize: 15, fontWeight: 600 },
      intro: { fontSize: 13, color: 'var(--dsw-alias-label-tertiary)', margin: 0 },
      field: { display: 'flex', flexDirection: 'column', gap: 4 },
      label: { fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-tertiary)' },
      row: { display: 'flex', gap: 8, alignItems: 'center' },
      input: { flex: 1, font: 'inherit', fontSize: 13, padding: '6px 8px', border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 6, color: 'var(--dsw-alias-label-primary)', background: 'transparent', outline: 'none' },
      button: { font: 'inherit', fontSize: 13, padding: '6px 14px', borderRadius: 6, border: '0.5px solid var(--dsw-alias-border-l2)', cursor: 'pointer', color: 'var(--dsw-alias-label-primary)', background: 'transparent', whiteSpace: 'nowrap' },
      error: { fontSize: 13, color: 'var(--dsw-alias-state-danger-primary, #d93025)', margin: 0 },
      ok: { fontSize: 13, color: 'var(--dsw-alias-label-tertiary)', margin: 0 },
      examples: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)', margin: 0, lineHeight: 1.7 },
      examplesHeading: { fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-tertiary)', margin: 0 },
    };
    const isMac = typeof navigator !== 'undefined'
      && /Mac|iPhone|iPad/.test(String(navigator.platform || navigator.userAgent || ''));

    function apply(ctx) {
      const t = ctx.locale.bind(NS);
      ctx.effect(() => ctx.locale.register(NS, DICT), 'intellij-mcp: locale');

      function SettingsCard() {
        const [snap, setSnap] = React.useState(null);
        const [draft, setDraft] = React.useState({});
        const [busy, setBusy] = React.useState(false);
        const [error, setError] = React.useState(null);
        const [saved, setSaved] = React.useState(false);

        React.useEffect(() => {
          const form = ctx.configForms.get(NAMESPACE);
          const sync = () => setSnap(form.getSnapshot());
          sync();
          return form.subscribe(sync);
        }, []);

        const status = snap === null ? 'loading' : snap.status;
        const valueOf = (field) => {
          if (draft[field] !== undefined) return draft[field];
          return snap && snap.value && typeof snap.value[field] === 'string' ? snap.value[field] : '';
        };
        const setField = (field, v) => { setDraft((d) => ({ ...d, [field]: v })); setSaved(false); };

        const save = async () => {
          setBusy(true);
          setError(null);
          setSaved(false);
          try {
            const form = ctx.configForms.get(NAMESPACE);
            for (const field of FIELDS) {
              const accepted = await form.set(field, String(valueOf(field)).trim());
              if (!accepted) { setError(t('refused')); return; }
            }
            setSaved(true);
            setDraft({});
          } catch (caught) {
            setError(`${t('loadError')} ${String((caught && caught.message) || caught)}`);
          } finally {
            setBusy(false);
          }
        };

        const browse = async () => {
          const picker = ctx.remote.directoryPicker;
          if (!picker || typeof picker.pick !== 'function') {
            setError(t('pickerUnavailable'));
            return;
          }
          setBusy(true);
          setError(null);
          setSaved(false);
          try {
            const result = await picker.pick();
            if (!result || result.ok !== true || typeof result.value !== 'string') {
              setError(t('pickFailed'));
            } else {
              setField('idePath', result.value);
            }
          } catch (caught) {
            setError(String((caught && caught.message) || caught));
          } finally {
            setBusy(false);
          }
        };

        const examples = h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          h('p', { style: S.examplesHeading }, t('examplesHeading')),
          h('p', { style: S.examples }, t('exampleIdeMac')),
          h('p', { style: S.examples }, t('exampleIdeWin')),
          h('p', { style: S.examples }, t('exampleIdeLinux')),
          h('p', { style: S.examples }, t('exampleMcp')),
          h('p', { style: S.examples }, t('exampleProject')),
          isMac ? h('p', { style: S.examples }, t('browseNote')) : null,
        );

        if (status === 'loading') {
          return h('div', { style: S.wrap }, h('h3', { style: S.heading }, t('heading')), h('p', { style: S.intro }, '…'));
        }
        if (status === 'unavailable') {
          return h('div', { style: S.wrap }, h('h3', { style: S.heading }, t('heading')), h('p', { style: S.intro }, t('unavailable')));
        }

        const fieldRow = (labelKey, field, withBrowse) => {
          const input = h('input', {
            style: S.input,
            value: valueOf(field),
            spellCheck: false,
            'aria-label': t(labelKey),
            onChange: (event) => setField(field, event.target.value),
          });
          const browseButton = withBrowse && isMac
            ? h('button', { style: S.button, disabled: busy, onClick: browse }, t('browse'))
            : null;
          return h('div', { style: S.field, key: field },
            h('label', { style: S.label }, t(labelKey)),
            h('div', { style: S.row }, input, browseButton),
          );
        };

        const saveButton = h('button', {
          style: S.button,
          disabled: busy || (snap !== null && snap.writable === false),
          onClick: save,
          alignSelf: 'flex-start',
        }, busy ? t('saving') : t('save'));

        return h('div', { style: S.wrap },
          h('h3', { style: S.heading }, t('heading')),
          h('p', { style: S.intro }, t('intro')),
          fieldRow('idePath', 'idePath', true),
          fieldRow('mcpUrl', 'mcpUrl', false),
          fieldRow('projectPath', 'projectPath', false),
          saveButton,
          snap !== null && snap.writable === false ? h('p', { style: S.error }, t('notWritable')) : null,
          saved ? h('p', { style: S.ok }, t('saved')) : null,
          error !== null ? h('p', { style: S.error }, error) : null,
          examples,
        );
      }

      // Top-level settings section — the same slot the figma and atlassian
      // sections register into (settings.section), placed with them at order
      // 100, not a tab inside the built-in Plugins section.
      ctx.slots.inject('settings.section', () => {
        const unregister = ctx.slots.register(
          {
            name: 'settings.section',
            id: 'intellij-mcp',
            label: () => t('sectionLabel'),
            locale: NS,
            order: 100,
            inject: () => ({}),
          },
          () => h(SettingsCard),
        );
        return unregister;
      });
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote.directoryPicker', 'configForms'],
      apply,
    };
  },
});
