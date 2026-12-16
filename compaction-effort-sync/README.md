# compaction-effort-sync install package

Host plugin that fixes provider prefix cache misses during compaction.
Compaction summarization calls are built without a reasoning effort, so
providers that fold the tier into their cache key (such as an Unsloth Studio
gateway) treat the call as cold even though the prompt prefix is identical.
This plugin tracks each session's latest model selection and backfills that
effort onto compaction calls targeting the same provider and model, before
dispatch.

Behavioral notes:

- Only touches hand-built calls marked `purpose: "compaction"` that carry no
  effort of their own; normal turns are untouched.
- A separately configured summarization target (different provider or model)
  is left alone.
- The first turn after any compaction still pays a full cold input by design
  (the prefix is rewritten with the summary); this plugin only fixes the
  summarization call itself.

Contents:

- bundle files at this level (package.json, index.js, cordis.patch.yml, locale/, icon.svg)
- `install/compaction-effort-sync-1.0.0.tgz`: prepacked npm tarball for one-command install

## Install (no agent needed)

Run in proot. Adjust the profile name if yours is not `web`. pnpm must exist
in proot; if missing run `corepack enable pnpm` first.

```sh
dsh plugin --profile web add "<abs path to this package>/install/compaction-effort-sync-1.0.0.tgz"
```

The command registers the dependency and enables the bundle row in one step.
Unpacked directory works too: `dsh plugin --profile web add "<abs path to this package>"`.

Then restart the harness (no hot reload).

## Verify

- Row present in the composed profile:

  ```sh
  dsh --profile web --dump-config | grep compaction-effort-sync
  ```

- Behavioral check: run `/compact` once. The summarization call should now
  carry the session's reasoning effort; on a caching gateway its usage will
  show cache reads instead of a fully cold input.
