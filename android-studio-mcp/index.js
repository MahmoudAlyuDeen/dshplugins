// android-studio-mcp — guidance for the android_studio MCP tools, shipped
// with the bundle and injected into the system prompt so it reaches the
// model every turn. Active from install, gone on uninstall.
// (Pattern: @local/propose-intellij-diff RULE_TEXT.)

const ANDROID_STUDIO_GUIDE_TEXT = [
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
].join("\n");

export function apply(ctx, config) {
  const offPrompt = ctx.inject(["systemPrompt"], (scope) => {
    scope.systemPrompt.section({
      name: "android-studio-mcp:guide",
      order: 500,
      text: () => ANDROID_STUDIO_GUIDE_TEXT,
    });
  });
  return () => {
    offPrompt();
  };
}
