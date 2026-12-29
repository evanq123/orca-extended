# Optional provider budgets

The extended desktop supports budget plugins. A fresh installation includes native provider usage and quota readings. Install a budget plugin separately for monthly billing reports. Each desktop has its own plugin approvals, connection and storage. The usage menu shows local reports when the local host is selected. Stats also shows the reporting plugin.

## Installing a provider

Use Settings → Plugins to review the source and requested access before enabling a trusted worker. For a GitHub plugin, use `orca plugin install owner/repository` with the actual source and review the approval request. Follow the plugin’s setup instructions. Budget reports can be delayed. A displayed target does not enforce a spending limit.

The Gemini Budget add-on supplies Google Cloud billing and estimates for Gemini API chats. Keep subscriber credentials local to that plugin. Give each active installation its own subscription. Disable the previous consumer before enabling its replacement. Manage the connection in the plugin panel. Disable the plugin to stop updates and clear the display. Standard sign-in and account quotas continue to work.

## Implementing a provider

Use a trusted worker on a compatible extended host. Check `orca.host.has('usage.publishBudget')` before opening a connection. The [host methods](../reference/plugin-host-api.md) and generated plugin types describe the fields. Upstream version numbers alone do not guarantee this API.

- Request `usage:publish` to keep a worker active and send monthly snapshots. One plugin owns each provider ID until it publishes `off` or stops. Publish only display values. Keep subscription identifiers, account data and secrets out of snapshots and error messages.
- Request `usage:read` only to support optional activity estimates. Obtain the user's opt-in before polling. The host currently meters local Gemini API activity in Antigravity Chat. A plugin can read only its own active provider. The first poll starts collection. Poll at least once per minute while enabled and advance the in-memory cursor after saving each page. Each page holds at most 32 turns. Revocation, a provider change or a two-minute interruption ends collection. Activity is best effort and recent history is bounded to 256 turns.
- Stop estimates on a source revision change. Publish `off` to discard pending activity before switching connections or turning off tracking. Store billing reports separately from local estimates. Never treat estimates as confirmed charges.
