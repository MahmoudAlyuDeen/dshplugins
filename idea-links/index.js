// idea-links — open local files from chat.
//
// Every mention of a local file renders as
//   [name](https://idea.local/open?file=<absolute path>[&line=<n>])
// Clicking it opens the file in the IDE with no browser window, tab, or
// dialog. This plugin injects the system-prompt section that mandates the
// link format and serves the same-origin route the click is routed to; the
// route hands the file to the OS with `open idea://…` (LaunchServices routes
// the `idea` scheme to the IDE — no browser protocol dialog).

import { spawn } from "node:child_process";

export const inject = ["systemPrompt", "webServer"];

const ROUTE = "/idea-links";

const GUIDE_TEXT = [
  "Render every mention of a local file — by path, by file name, or by any symbol, variable, or function declared in a workspace file — as an idea-links link with the file name as its text:",
  "  [name](https://idea.local/open?file=<absolute file path>[&line=<n>])",
  "Use &line=<n> only when the exact line is known; such links reveal that line in the editor. If the link carries &line=<n>, the visible text must show the same line number (e.g. [name.kt:12](https://idea.local/open?file=<absolute file path>&line=12)).",
  "For mentions of a symbol, variable, or function, point &line=<n> at its declaration and show that line in the visible text the same way.",
  "NEVER fall back to a non-link mention, under any circumstance: plain paths, backticks, code spans, bold or italic names, custom schemes (idea://, file://), http/https URLs, bare or relative paths, and prose names that resolve to a workspace declaration are all invalid; naming a class, function, or variable without a link is invalid even if it reads as prose rather than a path; repeats and table cells count as mentions too. Every mention of a local file or of its symbols is an idea-links link. Web links (http/https) are unaffected.",
  "Percent-encode spaces in the path; link only absolute paths to files that exist.",
].join("\n");

export function apply(ctx) {
  const offGuide = ctx.systemPrompt.section({
    name: "idea-links:guide",
    order: 510,
    text: () => GUIDE_TEXT,
  });

  const offRoute = ctx.webServer.register({
    kind: "prefix",
    path: ROUTE,
    handler: (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const file = url.searchParams.get("file");
      const line = url.searchParams.get("line");
      if (file) {
        let target = `idea://open?file=${encodeURIComponent(file)}`;
        if (line !== null) target += `&line=${line}`;
        spawn("/usr/bin/open", [target], { stdio: "ignore" }).on("error", () => { /* fire-and-forget */ });
      }
      res.writeHead(204);
      res.end();
    },
  });

  return () => {
    offGuide();
    offRoute();
  };
}