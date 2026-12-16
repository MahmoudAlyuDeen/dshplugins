// propose-intellij-diff — the only landing path for file changes in
// IntelliJ-based projects: stage a proposal, open the native diff window,
// report the applied edits, clean up. Built for read-only sessions: the
// staging write happens in trusted plugin code, so no sandbox escalation is
// needed and the session never leaves its file policy.
//
// Install note: this bundle declares @deepseek-ai/schemastery (the Config
// schema the settings pane edits). Install local copies in COPY mode (a
// `file:` spec, not `link:`) so the installer fetches the dependency into
// the profile store — a linked bundle resolves bare imports from its source
// folder, where the dependency does not exist.

import { spawn } from "node:child_process";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import z from "@deepseek-ai/schemastery";

export const inject = ["tools"];

export const Config = z.object({
  // Volatile so the settings system exposes it as an editable form field
  // (non-volatile fields are filtered out of the editable forms), and so a
  // pane save applies live to the running plugin without a remount.
  idePath: z.string().default("").volatile(),
});

const RULE_TEXT = [
  "IntelliJ-based projects (Android Studio, WebStorm, IntelliJ IDEA, PyCharm, and similar): the only",
  "landing path for file changes is the propose_intellij_diff tool. Read the current file state from",
  "disk first, then call propose_intellij_diff with the complete desired new content. Never write,",
  "edit, or patch project files directly: write/edit tools, shell redirects, and the IDE's write-MCP",
  "tools (apply_patch, create_new_file, reformat_file, rename_refactoring, execute_terminal_command)",
  "are forbidden for landing. The user reviews and applies hunks in the native diff window; landing is",
  "their action there. The Apply Patch dialog has no programmatic opener — do not pursue it.",
  "",
  "Proposing is the default action — never ask permission to propose. Whenever you identify or decide",
  "on a change to a project file, call propose_intellij_diff immediately, in the same turn. The user's",
  "approval IS applying hunks in the diff window; asking in chat first duplicates that gate and wastes",
  "a turn. Ask about the substance of a change only when the intent itself is ambiguous — never about",
  "whether to propose it.",
].join("\n");

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

// macOS accepts exactly one path: the app bundle itself. The bundle's own
// Info.plist (CFBundleExecutable) names the launcher — structured resolution
// of an explicitly chosen app, not detection. Any other macOS path is
// refused, never normalized or guessed at.
async function resolveLauncher(raw) {
  const p = raw.trim();
  if (p.length === 0) return { launcher: "", missing: true };
  if (process.platform !== "darwin") return { launcher: p, missing: false };
  if (!p.toLowerCase().endsWith(".app")) {
    return { launcher: "", error: "on macOS, idePath must be the app bundle itself (e.g., /Applications/Android Studio.app)" };
  }
  const plist = path.join(p, "Contents", "Info.plist");
  let xml;
  try {
    xml = await readFile(plist, "utf8");
  } catch {
    return { launcher: "", error: `could not read ${plist} — the app bundle looks damaged or non-standard` };
  }
  const match = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(xml);
  if (match === null) {
    return { launcher: "", error: `no CFBundleExecutable in ${plist} — the app bundle looks damaged` };
  }
  return { launcher: path.join(p, "Contents", "MacOS", match[1].trim()), missing: false };
}

// The session workspace is the staging boundary and the base for relative
// target paths. Resolve it from the calling agent's session, with fallbacks.
function workspaceRootOf(exec, ctx) {
  const agent = exec && exec.agent;
  const direct = agent && agent.session && agent.session.header && agent.session.header.cwd;
  if (typeof direct === "string" && direct.length > 0) return direct;
  const viaMeta = agent && agent.meta && agent.meta.cwd;
  if (typeof viaMeta === "string" && viaMeta.length > 0) return viaMeta;
  const id = agent && (agent.id ?? agent.sessionId);
  if (typeof id === "string" && ctx.sessions && typeof ctx.sessions.get === "function") {
    try {
      const session = ctx.sessions.get(id);
      const cwd = session && session.header && session.header.cwd;
      if (typeof cwd === "string" && cwd.length > 0) return cwd;
    } catch {
      // Unresolved below.
    }
  }
  return undefined;
}

// Git-free result read: the pre-window snapshot is piped into the system diff
// against the post-window file, so the report works for tracked and untracked
// files alike and reports every applied edit (the user may apply some hunks).
function pipeDiff(before, target) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn("/usr/bin/diff", ["-u", "--label", "before-window", "--label", path.basename(target), "-", target]);
    } catch (error) {
      resolve(`(diff unavailable: ${messageOf(error)})`);
      return;
    }
    let out = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.on("error", () => resolve("(diff unavailable)"));
    child.on("close", () => resolve(out));
    try {
      child.stdin.end(before);
    } catch {
      child.kill();
      resolve("(diff unavailable)");
    }
  });
}

function renderResult(value) {
  if (value.status === "already-applied") return `No window opened: ${value.file} already contains the proposed content.`;
  if (value.status === "no-edits") return `Window closed; ${value.file} unchanged (no hunks applied).`;
  if (value.status === "cancelled") return `Cancelled; staging removed.`;
  if (value.status === "error") return `Error for ${value.file}: ${value.detail || "unknown"}`;
  return `Window closed; edits applied to ${value.file}.\n\n${value.appliedEdits || ""}`;
}

export function apply(ctx, config) {
  // The rule ships with the plugin: active from install, gone on uninstall.
  const offPrompt = ctx.inject(["systemPrompt"], (scope) => {
    scope.systemPrompt.section({
      name: "propose-intellij-diff:rule",
      order: 500,
      text: RULE_TEXT,
    });
  });

  const offTool = ctx.tools.register({
    name: "propose_intellij_diff",
    description: "Propose a change to one file and open the native diff window of an IntelliJ-based IDE (Android Studio, WebStorm, IntelliJ IDEA, and similar) for review — the only landing path for project files. Pass the complete desired new content; the user applies hunks in the window (landing stays their action). Stages a temporary copy under dsh-proposals/, blocks until the window closes (no timeout), then returns the applied edits as a git-free unified diff and removes the staging copy.",
    parameters: {
      type: "object",
      properties: {
        file: { type: "string", description: "File to propose a change for: absolute, or relative to the session workspace." },
        content: { type: "string", description: "The complete desired new content of the file." },
      },
      required: ["file", "content"],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["already-applied", "no-edits", "window-closed", "cancelled", "error"] },
          file: { type: "string" },
          appliedEdits: { type: "string", description: "Unified diff of the edits that landed; empty when none." },
          detail: { type: "string", description: "Failure reason when status is error." },
        },
        required: ["status", "file", "appliedEdits"],
        additionalProperties: false,
      },
      render: (args, value) => [{ type: "text", text: renderResult(value) }],
    },
    async execute(args, exec) {
      const fileArg = typeof args.file === "string" ? args.file : "";
      const content = typeof args.content === "string" ? args.content : "";
      const root = workspaceRootOf(exec, ctx);
      if (root === undefined) {
        return { status: "error", file: fileArg, appliedEdits: "", detail: "no workspace root for this call" };
      }
      const target = path.isAbsolute(fileArg) ? fileArg : path.resolve(root, fileArg);

      // Step 1: always read the current state from disk — it feeds both the
      // guard and the before-snapshot for the result read.
      let before;
      try {
        before = await readFile(target, "utf8");
      } catch (error) {
        return { status: "error", file: fileArg, appliedEdits: "", detail: `cannot read target: ${messageOf(error)}` };
      }
      if (content === before) {
        return { status: "already-applied", file: fileArg, appliedEdits: "" };
      }

      // The launcher is explicit config only — no detection, no fallback
      // scan. An unset path points at the settings pane; a macOS `.app` path
      // resolves through the bundle's own Info.plist. The field is volatile:
      // it arrives as a live wrapper read with .get(), so a pane save takes
      // effect on the next call without a remount.
      const raw = config ? config.idePath : undefined;
      const unwrapped = raw && typeof raw.get === "function" ? raw.get() : raw;
      const resolved = await resolveLauncher(typeof unwrapped === "string" ? unwrapped : "");
      if (resolved.missing) {
        return {
          status: "error",
          file: fileArg,
          appliedEdits: "",
          detail: "idePath is not set — open Settings → Plugins → Propose IntelliJ Diff and point it at your IDE (on macOS you can pick the app; elsewhere paste the full launcher path)",
        };
      }
      if (resolved.error !== undefined) {
        return { status: "error", file: fileArg, appliedEdits: "", detail: resolved.error };
      }

      // Step 2: stage the proposal (trusted host code — no escalation needed).
      const stagingDir = path.join(root, "dsh-proposals");
      const extension = path.extname(target).length > 0 ? path.extname(target) : ".txt";
      const staging = path.join(stagingDir, `propose-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${extension}`);
      await mkdir(stagingDir, { recursive: true });
      await writeFile(staging, content);

      // Steps 3–5: window, result read, cleanup — cleanup runs on every path.
      let status = "error";
      let detail = null;
      let appliedEdits = "";
      try {
        const exitCode = await new Promise((resolve, reject) => {
          // The launcher's lifetime is the window's lifetime — the only
          // reliable completion signal. No timeout: wait as long as needed.
          const child = spawn(resolved.launcher, ["diff", target, staging], { stdio: "ignore" });
          child.on("error", reject);
          child.on("exit", (code) => resolve(code));
          if (exec.signal) {
            const onAbort = () => { try { child.kill(); } catch { /* already gone */ } };
            if (exec.signal.aborted) onAbort();
            exec.signal.addEventListener("abort", onAbort, { once: true });
          }
        });
        if (exec.signal && exec.signal.aborted) {
          status = "cancelled";
        } else if (exitCode === 0) {
          const after = await readFile(target, "utf8");
          appliedEdits = after === before ? "" : await pipeDiff(before, target);
          status = appliedEdits.length > 0 ? "window-closed" : "no-edits";
        } else {
          detail = `IDE diff launcher exited with ${String(exitCode)}`;
        }
      } catch (error) {
        const hint = /ENOENT/.test(messageOf(error))
          ? " (launcher path wrong? set it in Settings → Plugins → Propose IntelliJ Diff)"
          : "";
        detail = `IDE diff launcher failed${hint}: ${messageOf(error)}`;
      } finally {
        try { await unlink(staging); } catch { /* staging already gone */ }
      }

      const result = { status, file: fileArg, appliedEdits };
      if (detail !== null) result.detail = detail;
      return result;
    },
  });

  return () => {
    offTool();
    offPrompt();
  };
}
