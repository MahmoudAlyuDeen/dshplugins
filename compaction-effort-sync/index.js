// Stamps the session's active reasoning effort onto hand-built LLM calls that
// omit it, notably compaction summarization (purpose "compaction").
//
// compaction-basic picks its summarization target from the session's own request
// header and replays the conversation so the provider's warm prefix cache is
// reused — but it copies only provider/model off that header and drops
// reasoningEffort. Providers that fold the reasoning tier into the cache key then
// see a tier change and re-prefill the whole prompt cold. This plugin performs the
// same read compaction-basic does — the session's live request header — and copies
// the effort back, keeping the wire tier identical to the session's turns.
//
// The session is looked up by the call's own id in the sessions service, so each
// compaction gets its own session's tier: no tracking, no matching, no shared
// state, and nothing to keep in sync across sessions.

export default {
  // cordis gates service access on the fiber's inject list; without declaring it
  // the plugin context has no `sessions` service.
  inject: ["sessions"],
  apply(ctx) {
    ctx.on("llm/stream", (options, next) => {
      if (
        options &&
        options.purpose === "compaction" &&
        options.reasoningEffort === undefined &&
        typeof options.sessionId === "string"
      ) {
        // The same read compaction-basic makes for its target. It sets
        // provider/model off this header but leaves reasoningEffort unset.
        const latest = ctx.sessions.get(options.sessionId)?.requestHeader()?.config;
        if (latest && typeof latest.reasoningEffort === "string" && latest.reasoningEffort.length > 0) {
          try {
            options.reasoningEffort = latest.reasoningEffort;
          } catch {
            // Frozen request: leave it untouched.
          }
        }
      }
      return next();
    });
  }
};
