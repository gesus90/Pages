const ANTIGRAVITY_FAILURE_CODES = new Set([
  "antigravity_acp_unsupported",
  "antigravity_configuration_unmanaged",
  "provider_auth_failed",
  "plan_model_unavailable",
  "plan_reasoning_unsupported",
]);

function modelsOf(tool, stdout) {
  if (tool === "codex") {
    const entries = JSON.parse(stdout).models;
    if (!Array.isArray(entries)) return [];
    return entries
      .filter((entry) => entry.visibility === "list")
      .map((entry) => ({
        id: entry.slug,
        name: entry.display_name ?? entry.slug,
        reasoningEfforts: (entry.supported_reasoning_levels ?? []).map(
          (level) => level.effort,
        ),
      }));
  }
  const reply = stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find(
      (message) =>
        message.type === "control_response" &&
        message.response?.request_id === "pages-model-catalog",
    );
  const entries = reply?.response?.response?.models;
  if (reply?.response?.subtype !== "success" || !Array.isArray(entries))
    return [];
  return entries
    .filter((entry) => !entry.disabled)
    .map((entry) => ({
      id: entry.resolvedModel ?? entry.value,
      name: entry.displayName ?? entry.value,
      reasoningEfforts: entry.supportedEffortLevels ?? [],
    }));
}

function validModel(model) {
  return (
    typeof model.id === "string" &&
    /^[a-zA-Z0-9/~_.:+-]{1,200}$/.test(model.id) &&
    typeof model.name === "string" &&
    /^[^\p{Cc}]{1,200}$/u.test(model.name) &&
    Array.isArray(model.reasoningEfforts) &&
    model.reasoningEfforts.length <= 10 &&
    model.reasoningEfforts.every(
      (effort) => typeof effort === "string" && /^[a-z_]{1,40}$/.test(effort),
    )
  );
}

/** Keeps the first position of each valid model in the Codex or Claude picker. */
export function readCliModels(tool, stdout) {
  const models = modelsOf(tool, stdout).filter(validModel);
  const byId = new Map(models.map((model) => [model.id, model]));
  return [...byId.values()].slice(0, 1000);
}

function selectionFailure(message, failureCode) {
  return Object.assign(new Error(message), { failureCode, reason: null });
}

function requireAntigravityStatus(inventory, inventoryError) {
  if (
    inventory?.authentication === "not_logged_in" ||
    inventoryError?.pagesCode === "provider_auth_failed"
  )
    throw selectionFailure(
      "Runner Antigravity account login required",
      "provider_auth_failed",
    );
  if (ANTIGRAVITY_FAILURE_CODES.has(inventoryError?.pagesCode))
    throw selectionFailure(
      "Antigravity selection unavailable. Update the runner or reconnect this execution context.",
      inventoryError.pagesCode,
    );
  if (inventory?.acp?.status !== "verified")
    throw selectionFailure(
      "Antigravity ACP adapter unsupported or unavailable",
      "antigravity_acp_unsupported",
    );
  if (inventory.authentication !== "authenticated")
    throw selectionFailure(
      "Runner could not verify the Antigravity status check",
      "cli_check_failed",
    );
}

function requireCliStatus(tool, inventory, inventoryError) {
  if (tool === "antigravity")
    return requireAntigravityStatus(inventory, inventoryError);
  if (tool === "opencode") {
    if (!inventory)
      throw selectionFailure(
        "OpenCode inventory unavailable",
        "cli_check_failed",
      );
    if (inventory.acp?.status === "incompatible")
      throw selectionFailure(
        "OpenCode ACP adapter unsupported",
        "opencode_acp_unsupported",
      );
    return;
  }
  if (inventory?.authentication === "not_logged_in")
    throw selectionFailure(
      "Runner agent account login required",
      "provider_auth_failed",
    );
  if (inventory?.authentication !== "authenticated")
    throw selectionFailure(
      `Runner could not run the ${tool} status check`,
      "cli_check_failed",
    );
}

/** Rechecks the requested selection against the host's current CLI catalog before launch. */
export function requireCliSelection(command, inventory, inventoryError) {
  const { program, managed } = command;
  const tool = program.route.tool;
  requireCliStatus(tool, inventory, inventoryError);

  const name = tool === "antigravity" ? "Antigravity" : tool;
  const hasManagedCatalog = Boolean(
    managed?.ownerId ||
    (managed?.connectionId && ["antigravity", "opencode"].includes(tool)),
  );
  if (
    !hasManagedCatalog &&
    inventory.catalogRevision !== program.route.catalogRevision
  )
    throw selectionFailure(
      `${name} catalog changed before start`,
      "plan_context_changed",
    );
  const model = inventory.models.find((entry) => entry.id === program.model);
  if (!model)
    throw selectionFailure(
      `${name} model ${program.model} unavailable`,
      "plan_model_unavailable",
    );
  if (
    program.reasoningEffort !== null &&
    !model.reasoningEfforts.includes(program.reasoningEffort)
  )
    throw selectionFailure(
      `${name} reasoning effort ${program.reasoningEffort} unsupported`,
      "plan_reasoning_unsupported",
    );
  if (!["read_only", "yolo", "full_environment"].includes(program.access))
    throw selectionFailure(
      `${name} execution access unsupported`,
      "plan_context_changed",
    );
}
