// Client half: a top-level Settings section (same shape as the figma /
// atlassian sections) pointing the tool at the local IDE installation.
// macOS gets a Browse button (the native dialog selects the .app bundle;
// the plugin resolves its launcher via Info.plist); elsewhere the field
// takes the full launcher path, because the runtime has no file-choosing
// surface.
//
// Configuration read/write goes through the settings shell's configForms
// service: get(namespace) returns a ConfigForm whose snapshot is observed
// for reads and whose set(field, value) serializes writes with the host's
// own revision fence, validation, and recovery. describe() returns the
// shared mirror (not a descriptor list) — it is NOT the read path.
//
// Every ctx property accessed must be declared in `inject` — cordis guards
// undeclared service access. The inject strings mirror the proven consumers
// (dsh-client-ui-settings, dsh-client-ui-workspace).

window.__ModuleLoader__.load({
  id: '@local/propose-intellij-diff',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'propose-intellij-diff.settings';
    const NAMESPACE = 'propose-intellij-diff';
    const DICT = {
      en: {
        sectionLabel: 'Propose IntelliJ Diff',
        heading: 'Propose IntelliJ Diff',
        intro: 'Points the propose_intellij_diff tool at your IDE launcher. Saved to the profile patch and applied live.',
        fieldLabel: 'IDE launcher path',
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
        exampleMac: 'macOS: /Applications/Android Studio.app',
        exampleWin: 'Windows: C:\\Program Files\\Android\\Android Studio\\bin\\studio64.exe',
        exampleLinux: 'Linux: /opt/android-studio/bin/studio.sh',
      },
    };
    const S = {
      wrap: { display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 640, color: 'var(--dsw-alias-label-primary)' },
      heading: { margin: 0, fontSize: 15, fontWeight: 600 },
      intro: { fontSize: 13, color: 'var(--dsw-alias-label-tertiary)', margin: 0 },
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
      ctx.effect(() => ctx.locale.register(NS, DICT), 'propose-intellij-diff: locale');

      function SettingsCard() {
        const [snap, setSnap] = React.useState(null);
        const [draft, setDraft] = React.useState(undefined);
        const [busy, setBusy] = React.useState(false);
        const [error, setError] = React.useState(null);
        const [saved, setSaved] = React.useState(false);

        React.useEffect(() => {
          const form = ctx.configForms.get(NAMESPACE);
          const sync = () => setSnap(form.getSnapshot());
          sync();
          const off = form.subscribe(sync);
          return off;
        }, []);

        const status = snap === null ? 'loading' : snap.status;
        const stored = snap && snap.value && typeof snap.value.idePath === 'string' ? snap.value.idePath : '';
        const value = draft !== undefined ? draft : stored;

        const save = async () => {
          setBusy(true);
          setError(null);
          setSaved(false);
          try {
            const accepted = await ctx.configForms.get(NAMESPACE).set('idePath', value.trim());
            if (accepted) {
              setSaved(true);
              setDraft(undefined);
            } else {
              setError(t('refused'));
            }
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
              setDraft(result.value);
            }
          } catch (caught) {
            setError(String((caught && caught.message) || caught));
          } finally {
            setBusy(false);
          }
        };

        const examples = h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          h('p', { style: S.examplesHeading }, t('examplesHeading')),
          h('p', { style: S.examples }, t('exampleMac')),
          h('p', { style: S.examples }, t('exampleWin')),
          h('p', { style: S.examples }, t('exampleLinux')),
          isMac ? h('p', { style: S.examples }, t('browseNote')) : null,
        );

        if (status === 'loading') {
          return h('div', { style: S.wrap }, h('h3', { style: S.heading }, t('heading')), h('p', { style: S.intro }, '…'));
        }
        if (status === 'unavailable') {
          return h('div', { style: S.wrap }, h('h3', { style: S.heading }, t('heading')), h('p', { style: S.intro }, t('unavailable')));
        }

        const input = h('input', {
          style: S.input,
          value,
          spellCheck: false,
          'aria-label': t('fieldLabel'),
          onChange: (event) => { setDraft(event.target.value); setSaved(false); },
        });
        const browseButton = isMac
          ? h('button', { style: S.button, disabled: busy, onClick: browse }, t('browse'))
          : null;
        const saveButton = h('button', {
          style: S.button,
          disabled: busy || (snap !== null && snap.writable === false),
          onClick: save,
        }, busy ? t('saving') : t('save'));

        return h('div', { style: S.wrap },
          h('h3', { style: S.heading }, t('heading')),
          h('p', { style: S.intro }, t('intro')),
          h('div', { style: S.row }, input, browseButton, saveButton),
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
            id: 'propose-intellij-diff',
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
