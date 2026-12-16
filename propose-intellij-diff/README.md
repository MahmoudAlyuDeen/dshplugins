# Propose IntelliJ Diff

The only landing path for file changes in IntelliJ-based projects (Android
Studio, WebStorm, IntelliJ IDEA, PyCharm, and similar): the agent proposes
through the `propose_intellij_diff` tool, and the user reviews and applies
hunks in the IDE's native diff window. Built for read-only sessions — the
staging write happens in trusted plugin code, so there are no escalation
prompts and the session never leaves its file policy.

## Install

**Copy mode is required** (a `file:` spec, not `link:`): the bundle declares
`@deepseek-ai/schemastery` (the Config schema the settings pane edits), and a
linked local bundle resolves bare imports from its source folder, where the
dependency cannot exist. A copy-mode install lets the package manager fetch
the dependency into the profile store, where the installed code resolves it.

Trade-off of copy mode: the installed code is a snapshot — every source edit
needs a reinstall (and restart) to take effect. A `link:` install has the
live dev loop but cannot carry dependencies.

After installing: the tool, the agent rule (a system-prompt section), and the
settings pane all ship with the bundle. No AGENTS.md or skill file is needed.

## Configure

Settings → Plugins → Propose IntelliJ Diff. There is no baked-in default and
no auto-detection — the path is explicit config only. Set it once; saving
persists into the profile patch and applies live.

**macOS** — the path is the app itself. Use Browse: the native dialog
selects the app bundle (the plugin resolves its launcher through the
bundle's `Info.plist` → `CFBundleExecutable`), or paste:

    /Applications/Android Studio.app

**Windows** — paste the full path to the executable (the runtime has no
file-choosing surface, so there is no Browse button):

    C:\Program Files\Android\Android Studio\bin\studio64.exe

**Linux** — paste the full path to the launcher script:

    /opt/android-studio/bin/studio.sh

Launcher names differ per IDE: `studio` (Android Studio), `webstorm`,
`idea` (IntelliJ IDEA), `pycharm`, …

If the path is unset, `propose_intellij_diff` fails with a message pointing
back to this pane. Nothing is scanned or guessed.

## Behavior

`propose_intellij_diff(file, content)` reads the target from disk, guards
(content identical to disk → no window opens), stages a copy under
`dsh-proposals/`, opens the IDE's native diff window via its launcher's
`diff` command, blocks until the window closes (no timeout), returns the
applied edits as a git-free unified diff, and deletes the staging copy —
including on error and cancellation paths. Landing is always the user's
action in the window.
