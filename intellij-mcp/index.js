// intellij-mcp — three responsibilities in one bundle:
//   1. guidance for the IDE's MCP tools (system-prompt section),
//   2. the propose_intellij_diff tool — the only landing path for file
//      changes, Codex apply_patch in, native diff window as the gate,
//   3. a read-only denylist guard over the IDE's write tools.
//
// Single file by design. Patch parsing, staging, window orchestration, the
// engine call, and the guard all live here.
//
// Install note: this bundle declares @deepseek-ai/schemastery (the Config
// schema the settings pane edits). Install in COPY mode (a `file:` spec, not
// `link:`) so the installer fetches the dependency into the profile store —
// a linked bundle resolves bare imports from its source folder, where the
// dependency does not exist.

import { spawn } from "node:child_process";
import { access, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import z from "@deepseek-ai/schemastery";

export const inject = ["tools"];

export const Config = z.object({
  // Volatile so the settings system exposes them as editable form fields and
  // a pane save applies live to the running plugin without a remount.
  idePath: z.string().default("").volatile(),
  mcpUrl: z.string().default("").volatile(),
  projectPath: z.string().default("").volatile(),
});

// ---------------------------------------------------------------------------
// Read-only denylist — tools NOT allowed in non-elevated (read-only) sessions.
// Matched against the full registry name. Everything else (builds, Gradle,
// reads) keeps running. Hand-maintained: a future write tool the IDE adds is
// allowed until added here — the accepted trade-off of a denylist.
// ---------------------------------------------------------------------------
const NOT_ALLOWED_IN_READ_ONLY = new Set([
  "mcp__intellij__apply_patch",
  "mcp__intellij__create_new_file",
  "mcp__intellij__reformat_file",
  "mcp__intellij__rename_refactoring",
  "mcp__intellij__execute_terminal_command",
]);

// The MCP server URL (mcpUrl) and the IDE project root (projectPath) come from
// Config — set in the settings pane; nothing URL- or path-related is hardcoded.
// The propose tool calls apply_patch directly over HTTP so engine application
// is not subject to the read-only denylist (the denylist gates the model's
// direct access, not the tool's own staging).

// ---------------------------------------------------------------------------
// Guidance + rule text (system-prompt sections).
// ---------------------------------------------------------------------------
const IDE_GUIDE_TEXT = [
  "Running Gradle tasks and run configurations through this MCP: the darkstores SDK is a",
  "Gradle composite (included) build, so its module is addressed one level deeper than it",
  "appears — the unit-test task is :darkstores:darkstores:testDebugUnitTest, and the",
  "single-level :darkstores:testDebugUnitTest does not exist.",
  "",
  "For a single test class or method, call get_run_configurations with the test file's",
  "filePath, then execute_run_configuration with the returned filePath + line run point;",
  "that executes only that test. For the whole module, use run_gradle_tasks with",
  ":darkstores:darkstores:testDebugUnitTest. For a named run configuration, list them with",
  "get_run_configurations (no filePath) and run via execute_run_configuration",
  "configurationName.",
  "",
  "Do not use --tests through run_gradle_tasks.scriptParameters to scope a single test — it",
  "does not narrow the run and the whole task still executes; scope to one test with the",
  "run-point path instead.",
  "",
  "Deictic references to the user's view (\"this\", \"that\", \"the current file\"): call",
  "get_all_open_file_paths to resolve them — activeFilePath is the focused tab, openFiles the",
  "rest — before reading or answering; ask only if the reference stays ambiguous.",
].join("\n");

const RULE_TEXT = [
  "IntelliJ-based projects (Android Studio, WebStorm, IntelliJ IDEA, PyCharm, and similar): the only",
  "landing path for file changes is the propose_intellij_diff tool. Read the current file state from",
  "disk first, then call propose_intellij_diff with a Codex apply_patch patch describing the change.",
  "Never write, edit, or patch project files directly: write/edit tools, shell redirects, and the",
  "IDE's write-MCP tools (apply_patch, create_new_file, reformat_file, rename_refactoring,",
  "execute_terminal_command) are forbidden for landing. The user reviews and applies hunks in the",
  "native diff window; landing is their action there. The Apply Patch dialog has no programmatic",
  "opener — do not pursue it.",
  "",
  "Proposing is the default action — never ask permission to propose. Whenever you identify or decide",
  "on a change to a project file, call propose_intellij_diff immediately, in the same turn. The user's",
  "approval IS applying hunks in the diff window; asking in chat first duplicates that gate and wastes",
  "a turn. Ask about the substance of a change only when the intent itself is ambiguous — never about",
  "whether to propose it.",
  "",
  "A *** Move to: section changes a file's path (rename or move) and MUST be content-identical: pair it",
  "with a context-only hunk (a single unchanged line).",
  "",
  "FORBIDDEN: a *** Move to: section carrying changed -/+ lines — a rename/move that also edits content.",
  "REQUIRED instead, when a file must be renamed/moved AND edited: put the content-identical *** Move to:",
  "section FIRST, then separate Update File sections on the new path for the edits; the queue applies",
  "sections in order. Never send whole-file content — the patch carries only the changed lines.",
].join("\n");

// ---------------------------------------------------------------------------
// Patch parsing + planning (pure; unit-verified before inlining).
// ---------------------------------------------------------------------------
const OP = {
  ADD: "ADD", EDIT: "EDIT", DELETE: "DELETE", RENAME: "RENAME", MOVE: "MOVE",
  ILLEGAL_RENAME_EDIT: "ILLEGAL_RENAME_EDIT",
};
const MARK = {
  BEGIN: "*** Begin Patch", END: "*** End Patch",
  ADD_FILE: "*** Add File:", UPDATE_FILE: "*** Update File:",
  DELETE_FILE: "*** Delete File:", MOVE_TO: "*** Move to:",
};
const OP_PREFIX = { ADD: "ADDING", EDIT: "EDITING", DELETE: "DELETING", RENAME: "RENAME", MOVE: "MOVE" };

function looksLikeGit(text) {
  return /^diff --git /m.test(text) || /^--- /.test(text) || /^\+\+\+ /.test(text)
    || /^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/m.test(text);
}

function parsePatch(text) {
  if (typeof text !== "string" || text.trim().length === 0) return { ok: false, error: "empty patch" };
  if (!text.includes(MARK.BEGIN)) {
    if (looksLikeGit(text)) return { ok: false, error: "git/unified-diff format is not supported — use the Codex apply_patch format" };
    return { ok: false, error: "unrecognized patch format — expected " + MARK.BEGIN + " ... " + MARK.END };
  }
  const lines = text.split("\n");
  const beginIdx = lines.findIndex((l) => l.trim() === MARK.BEGIN);
  let endIdx = -1;
  for (let i = beginIdx + 1; i < lines.length; i++) {
    if (lines[i].trim() === MARK.END) { endIdx = i; break; }
  }
  if (endIdx === -1) return { ok: false, error: "missing " + MARK.END };

  const body = lines.slice(beginIdx + 1, endIdx);
  const sections = [];
  let i = 0;
  while (i < body.length) {
    const t = body[i].trim();
    if (t.startsWith(MARK.ADD_FILE)) {
      const p = t.slice(MARK.ADD_FILE.length).trim();
      if (!p) return { ok: false, error: "Add File with no path" };
      const content = [];
      i++;
      while (i < body.length && !body[i].trim().startsWith("*** ")) {
        if (body[i].startsWith("+")) content.push(body[i].slice(1));
        i++;
      }
      sections.push({ op: OP.ADD, path: p, content });
      continue;
    }
    if (t.startsWith(MARK.UPDATE_FILE)) {
      const p = t.slice(MARK.UPDATE_FILE.length).trim();
      if (!p) return { ok: false, error: "Update File with no path" };
      i++;
      let newPath = null;
      if (i < body.length && body[i].trim().startsWith(MARK.MOVE_TO)) {
        newPath = body[i].trim().slice(MARK.MOVE_TO.length).trim();
        if (!newPath) return { ok: false, error: "Move to: with no path" };
        i++;
      }
      const hunks = [];
      let hunk = null;
      while (i < body.length && !body[i].trim().startsWith("*** ")) {
        const hl = body[i];
        if (hl.trim().startsWith("@@")) {
          if (hunk) hunks.push(hunk);
          hunk = { header: hl, lines: [], hasChanges: false };
        } else if (hunk) {
          hunk.lines.push(hl);
          if (hl.startsWith("-") || hl.startsWith("+")) hunk.hasChanges = true;
        }
        i++;
      }
      if (hunk) hunks.push(hunk);
      const hasChanges = hunks.some((h) => h.hasChanges);
      if (newPath !== null) {
        if (hasChanges) {
          sections.push({ op: OP.ILLEGAL_RENAME_EDIT, path: p, newPath });
        } else {
          // Same basename => a move (directory change); different basename => a rename.
          const isMove = path.basename(p) === path.basename(newPath);
          sections.push({ op: isMove ? OP.MOVE : OP.RENAME, path: p, newPath, hunks });
        }
      } else {
        sections.push({ op: OP.EDIT, path: p, hunks });
      }
      continue;
    }
    if (t.startsWith(MARK.DELETE_FILE)) {
      const p = t.slice(MARK.DELETE_FILE.length).trim();
      if (!p) return { ok: false, error: "Delete File with no path" };
      sections.push({ op: OP.DELETE, path: p });
      i++;
      continue;
    }
    i++;
  }
  if (sections.length === 0) return { ok: false, error: "no file operations found in the patch" };
  return { ok: true, sections };
}

function planBatch(sections) {
  if (!Array.isArray(sections) || sections.length === 0) return { ok: false, error: "no operations to propose" };
  const gates = [];
  for (const s of sections) {
    if (s.op === OP.ILLEGAL_RENAME_EDIT) {
      return { ok: false, error: "rename must be content-identical — a Move to: section with changed lines is not allowed" };
    }
    if (!s.path) return { ok: false, error: "operation missing a file path" };
    if ((s.op === OP.RENAME || s.op === OP.MOVE) && !s.newPath) return { ok: false, error: "rename/move missing a Move to: path" };
    gates.push(s);
  }
  return { ok: true, gates };
}

function renderUpdatePatch(filePath, hunks) {
  const out = [MARK.BEGIN, MARK.UPDATE_FILE + " " + filePath];
  for (const h of hunks || []) {
    out.push(h.header);
    for (const l of h.lines) out.push(l);
  }
  out.push(MARK.END);
  return out.join("\n");
}

function stagingName(gate) {
  // Rename/move stage copies name the destination so the diff window says what is happening.
  // The old file is already the other side of the comparison, so it is not repeated here.
  if (gate.op === OP.RENAME) return "RENAME to " + path.basename(gate.newPath);
  // Full destination path, segments joined with "›".
  if (gate.op === OP.MOVE) return "MOVE to " + String(gate.newPath).split("/").join(" › ");
  return (OP_PREFIX[gate.op] || "PROPOSING") + " " + path.basename(gate.path);
}

function beforeSnapshotName(baseName) {
  const dot = baseName.lastIndexOf(".");
  if (dot <= 0) return baseName + ".before";
  return baseName.slice(0, dot) + ".before" + baseName.slice(dot);
}

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

// Config values are volatile wrappers with .get(); normalize to a plain string.
function configValue(config, key) {
  const raw = config ? config[key] : undefined;
  if (raw && typeof raw.get === "function") return String(raw.get() || "");
  return typeof raw === "string" ? raw : "";
}

// macOS accepts exactly one path: the app bundle itself. The bundle's own
// Info.plist (CFBundleExecutable) names the launcher. Any other macOS path is
// refused, never normalized or guessed at.
async function resolveLauncher(raw) {
  const p = String(raw || "").trim();
  if (p.length === 0) return { launcher: "", missing: true };
  if (process.platform !== "darwin") return { launcher: p, missing: false };
  if (!p.toLowerCase().endsWith(".app")) {
    return { launcher: "", error: "on macOS, idePath must be the app bundle itself (e.g., /Applications/Android Studio.app)" };
  }
  const plist = path.join(p, "Contents", "Info.plist");
  let xml;
  try { xml = await readFile(plist, "utf8"); }
  catch { return { launcher: "", error: `could not read ${plist} — the app bundle looks damaged or non-standard` }; }
  const match = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(xml);
  if (match === null) return { launcher: "", error: `no CFBundleExecutable in ${plist} — the app bundle looks damaged` };
  return { launcher: path.join(p, "Contents", "MacOS", match[1].trim()), missing: false };
}

// Git-free result read: system diff of the before-snapshot against the
// post-window file. Works for tracked and untracked files alike.
function fileDiff(beforePath, targetPath) {
  return new Promise((resolve) => {
    const child = spawn("/usr/bin/diff", ["-u", "--label", "before", "--label", path.basename(targetPath), beforePath, targetPath]);
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("error", () => resolve(""));
    child.on("close", () => resolve(out));
  });
}

// ---------------------------------------------------------------------------
// Engine delegation — call the IDE's apply_patch over HTTP so hunk
// application (and its errors) come from the engine, verbatim. Absolute
// staging paths are used: the engine resolves them against its own project,
// and absolute paths inside the project are accepted (verified).
// ---------------------------------------------------------------------------
async function engineApplyPatch(patchText, serverUrl, projectPath) {
  const baseHeaders = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  const initRes = await fetch(serverUrl, {
    method: "POST",
    headers: baseHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "propose-intellij-diff", version: "1.0.0" } },
    }),
  });
  const sessionId = initRes.headers.get("mcp-session-id");
  if (!sessionId) throw new Error("MCP server returned no session id");
  const sessionHeaders = { ...baseHeaders, "Mcp-Session-Id": sessionId };
  await fetch(serverUrl, {
    method: "POST", headers: sessionHeaders,
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  });
  const callRes = await fetch(serverUrl, {
    method: "POST",
    headers: sessionHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0", id: 2, method: "tools/call",
      params: { name: "apply_patch", arguments: { input: patchText, projectPath } },
    }),
  });
  const raw = await callRes.text();
  let payload = raw;
  if (raw.includes("data:")) {
    const line = raw.split("\n").find((l) => l.startsWith("data:"));
    if (line) payload = line.slice(5).trim();
  }
  let parsed;
  try { parsed = JSON.parse(payload); }
  catch { throw new Error("unparseable MCP response: " + raw.slice(0, 200)); }
  if (parsed.error) throw new Error(parsed.error.message || "MCP error");
  const result = parsed.result || {};
  const text = (result.content && result.content[0] && result.content[0].text) || "";
  return { text, isError: result.isError === true };
}

// ---------------------------------------------------------------------------
// Staging + gates.
// ---------------------------------------------------------------------------
async function stageGate(gate, projectPath, mcpUrl) {
  // Staging always lives under the configurable project root, in a fixed
  // subfolder — never an arbitrary, separately-configurable path.
  const stagingDir = path.join(projectPath, "intellijmcpstaging");
  await mkdir(stagingDir, { recursive: true });
  const targetAbs = path.isAbsolute(gate.path) ? gate.path : path.resolve(projectPath, gate.path);
  const baseName = path.basename(gate.path);
  const stagingPath = path.join(stagingDir, stagingName(gate));
  const beforePath = path.join(stagingDir, beforeSnapshotName(baseName));

  if (gate.op === OP.ADD) {
    let exists = true;
    try { await access(targetAbs); } catch (e) { if (e.code === "ENOENT") exists = false; else throw e; }
    if (exists) throw new Error(`add target already exists: ${gate.path}`);
    await mkdir(path.dirname(targetAbs), { recursive: true });
    await writeFile(targetAbs, "");
    await writeFile(stagingPath, gate.content.join("\n") + (gate.content.length > 0 ? "\n" : ""));
    await writeFile(beforePath, "");
    return { op: gate.op, path: targetAbs, stagingPath, beforePath };
  }
  if (gate.op === OP.EDIT) {
    const content = await readFile(targetAbs, "utf8");
    await writeFile(beforePath, content);
    await writeFile(stagingPath, content);
    const res = await engineApplyPatch(renderUpdatePatch(stagingPath, gate.hunks), mcpUrl, projectPath);
    if (res.isError) throw new Error(res.text);
    // No-op guard: if the engine produced no change, the file already matches the proposal.
    // Error out here rather than opening a diff window with identical content.
    const stagedNow = await readFile(stagingPath, "utf8");
    if (stagedNow === content) {
      throw new Error("no change — the file already matches this proposal (nothing to apply)");
    }
    return { op: gate.op, path: targetAbs, stagingPath, beforePath, engineResult: res.text };
  }
  if (gate.op === OP.DELETE) {
    const content = await readFile(targetAbs, "utf8");
    await writeFile(beforePath, content);
    await writeFile(stagingPath, "");
    return { op: gate.op, path: targetAbs, stagingPath, beforePath };
  }
  if (gate.op === OP.RENAME || gate.op === OP.MOVE) {
    const content = await readFile(targetAbs, "utf8");
    const newPathAbs = path.isAbsolute(gate.newPath) ? gate.newPath : path.resolve(projectPath, gate.newPath);
    // Clobber guard: never overwrite an existing file at the destination.
    let destExists = true;
    try { await access(newPathAbs); } catch (e) { if (e.code === "ENOENT") destExists = false; else throw e; }
    if (destExists) throw new Error(`${gate.op === OP.MOVE ? "move" : "rename"} target already exists: ${gate.newPath}`);
    await writeFile(beforePath, content);
    await writeFile(stagingPath, content);
    // Content-identical check: a rename/move must not change content; the stage is a verbatim
    // copy, so verify it and error if it ever diverges.
    const stagedBack = await readFile(stagingPath, "utf8");
    if (stagedBack !== content) throw new Error("internal: rename/move staging diverged from the source content");
    return { op: gate.op, path: targetAbs, newPath: newPathAbs, stagingPath, beforePath };
  }
  throw new Error("unknown operation");
}

async function runGate(staged, launcher, signal) {
  const exitCode = await new Promise((resolve, reject) => {
    const child = spawn(launcher, ["diff", staged.path, staged.stagingPath], { stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (c) => resolve(c));
    if (signal) {
      const onAbort = () => { try { child.kill(); } catch { /* gone */ } };
      if (signal.aborted) onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
  void exitCode;

  if (staged.op === OP.RENAME || staged.op === OP.MOVE) {
    await mkdir(path.dirname(staged.newPath), { recursive: true });
    await rename(staged.path, staged.newPath);
    return { op: staged.op, path: staged.path, newPath: staged.newPath, status: "approved" };
  }

  let after = null;
  try { after = await readFile(staged.path, "utf8"); } catch { after = null; }
  let before = "";
  try { before = await readFile(staged.beforePath, "utf8"); } catch { before = ""; }

  if (staged.op === OP.ADD) {
    if (after !== null && after.length > 0) {
      return { op: staged.op, path: staged.path, status: "approved", diff: await fileDiff(staged.beforePath, staged.path) };
    }
    await unlink(staged.path);
    return { op: staged.op, path: staged.path, status: "rejected" };
  }
  if (staged.op === OP.DELETE) {
    if (after !== null && after.length === 0) {
      const diff = await fileDiff(staged.beforePath, staged.path);
      await unlink(staged.path);
      return { op: staged.op, path: staged.path, status: "approved", diff };
    }
    return { op: staged.op, path: staged.path, status: "rejected" };
  }
  // EDIT
  if (after !== null && after !== before) {
    const stagedContent = await readFile(staged.stagingPath, "utf8");
    if (after !== stagedContent) {
      return { op: staged.op, path: staged.path, status: "partial", diff: await fileDiff(staged.beforePath, staged.path) };
    }
    return {
      op: staged.op, path: staged.path, status: "approved",
      engineResult: staged.engineResult,
      diff: await fileDiff(staged.beforePath, staged.path),
    };
  }
  return { op: staged.op, path: staged.path, status: "rejected" };
}

async function cleanupGate(staged) {
  for (const p of [staged.stagingPath, staged.beforePath]) {
    try { await unlink(p); } catch { /* already gone */ }
  }
}

function renderResult(value) {
  const lines = [];
  for (const r of value.results || []) {
    let line = `${r.op} ${r.path}`;
    if (r.newPath) line += ` → ${r.newPath}`;
    line += `: ${r.status}`;
    if (r.engineResult) line += ` [engine: ${r.engineResult}]`;
    if (r.detail) line += ` (${r.detail})`;
    lines.push(line);
    if (r.diff) lines.push(r.diff);
  }
  // Surface the real error: a top-level failure (parse/plan/config) has no per-op results, while a
  // mid-batch gate failure carries its detail on the result line above — never swallowed as "unknown".
  if (lines.length === 0) return "Error: " + (value.detail || "unknown");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Plugin entry.
// ---------------------------------------------------------------------------
export function apply(ctx, config) {
  const offGuide = ctx.inject(["systemPrompt"], (scope) => {
    scope.systemPrompt.section({ name: "intellij-mcp:guide", order: 500, text: () => IDE_GUIDE_TEXT });
  });
  const offRule = ctx.inject(["systemPrompt"], (scope) => {
    scope.systemPrompt.section({ name: "intellij-mcp:rule", order: 500, text: () => RULE_TEXT });
  });

  let offGuardFn;
  const offGuard = ctx.inject(["tools", "sandboxPolicy"], (scope) => {
    offGuardFn = scope.tools.guard((exec) => {
      const session = exec && exec.agent && exec.agent.session;
      const mode = session ? scope.sandboxPolicy.resolve({ session }).mode : undefined;
      if (mode === "read-only" && NOT_ALLOWED_IN_READ_ONLY.has(exec.name)) {
        return "this tool is not allowed in read-only sessions — propose changes with propose_intellij_diff instead";
      }
      return undefined;
    });
  });

  const offTool = ctx.tools.register({
    name: "propose_intellij_diff",
    description: "Propose file changes and open the native diff window of an IntelliJ-based IDE for review — the only landing path for project files. Input is a single argument, `patch`: a Codex apply_patch patch (Add File / Update File / Delete File / Update File + *** Move to: to rename or move). No other arguments are accepted. The user applies hunks in the window (landing stays their action); a rejection stops the queue. Stages copies under <projectPath>/intellijmcpstaging/ and removes them afterward.",
    parameters: {
      type: "object",
      properties: {
        patch: { type: "string", description: "A Codex apply_patch patch: *** Begin Patch ... *** End Patch with Add/Update/Delete File sections. Update File may carry *** Move to: for a content-identical rename or move (path change); it must not carry changed -/+ lines." },
      },
      required: ["patch"],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["approved", "rejected", "error"] },
          results: {
            type: "array",
            items: {
              type: "object",
              properties: {
                op: { type: "string" },
                path: { type: "string" },
                newPath: { type: "string" },
                status: { type: "string" },
                engineResult: { type: "string" },
                diff: { type: "string" },
                detail: { type: "string" },
              },
            },
          },
          detail: { type: "string" },
        },
        required: ["status", "results"],
      },
      render: (args, value) => [{ type: "text", text: renderResult(value) }],
    },
    async execute(args, exec) {
      const patch = typeof args.patch === "string" ? args.patch : "";
      const parsed = parsePatch(patch);
      if (!parsed.ok) return { status: "error", results: [], detail: parsed.error };
      const planned = planBatch(parsed.sections);
      if (!planned.ok) return { status: "error", results: [], detail: planned.error };

      const idePath = configValue(config, "idePath");
      const mcpUrl = configValue(config, "mcpUrl");
      const projectPath = configValue(config, "projectPath");
      if (!idePath) return { status: "error", results: [], detail: "idePath is not set — open Settings → IntelliJ MCP and point it at your IDE" };
      if (!mcpUrl) return { status: "error", results: [], detail: "mcpUrl is not set — open Settings → IntelliJ MCP and set the MCP server URL" };
      if (!projectPath) return { status: "error", results: [], detail: "projectPath is not set — open Settings → IntelliJ MCP and set your IDE project root" };
      const resolved = await resolveLauncher(idePath);
      if (resolved.missing) return { status: "error", results: [], detail: "idePath is not set — open Settings → IntelliJ MCP and point it at your IDE" };
      if (resolved.error) return { status: "error", results: [], detail: resolved.error };

      const results = [];
      let finalStatus = "approved";
      let stopIndex = -1;
      for (let i = 0; i < planned.gates.length; i++) {
        const gate = planned.gates[i];
        let staged;
        try {
          staged = await stageGate(gate, projectPath, mcpUrl);
        } catch (e) {
          results.push({ op: gate.op, path: gate.path, status: "error", detail: messageOf(e) });
          finalStatus = "error";
          stopIndex = i;
          break;
        }
        let result;
        try {
          result = await runGate(staged, resolved.launcher, exec.signal);
        } catch (e) {
          result = { op: gate.op, path: gate.path, status: "error", detail: messageOf(e) };
        } finally {
          await cleanupGate(staged);
        }
        results.push(result);
        if (result.status === "rejected") { finalStatus = "rejected"; stopIndex = i; break; }
        if (result.status === "error") { finalStatus = "error"; stopIndex = i; break; }
      }
      if (stopIndex >= 0) {
        for (let j = stopIndex + 1; j < planned.gates.length; j++) {
          results.push({ op: planned.gates[j].op, path: planned.gates[j].path, status: "skipped" });
        }
      }
      return { status: finalStatus, results };
    },
  });

  return () => {
    offGuide();
    offRule();
    offGuard();
    if (offGuardFn) offGuardFn();
    offTool();
  };
}
