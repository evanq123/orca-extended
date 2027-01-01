# Local Builds & External Harness Contract

## Building Locally

Install Node 24+ and pnpm matching `packageManager` in `package.json`, then run:

- **Linux (x86_64 AppImage):**
  ```bash
  pnpm install --frozen-lockfile
  pnpm -C mobile install --frozen-lockfile
  pnpm run build:desktop && pnpm run ensure:electron-runtime
  pnpm exec electron-builder --config config/electron-builder.config.cjs --linux AppImage --x64
  # Or `pnpm run build:linux` if `rpmbuild` is installed for AppImage + deb + rpm.
  ```
- **macOS (Apple Silicon / Intel):**
  ```bash
  pnpm install --frozen-lockfile
  pnpm -C mobile install --frozen-lockfile
  pnpm run build:mac
  ```
- **Windows:**
  ```bash
  pnpm install --frozen-lockfile
  pnpm -C mobile install --frozen-lockfile
  pnpm run build:win
  ```

## Publishing the fork

### Release checklist

1. Keep the stable upstream version (for example `1.4.323`) in `package.json`. When updating upstream, merge a reviewed stable tag and move inherited workflows to `.github/upstream-workflows/`. Only the manual `fork-release.yml` belongs in `.github/workflows/`.
2. In [evanq123/orca-extended](https://github.com/evanq123/orca-extended), open a PR from a same-repository `release/<name>` branch into `fork/stable`. Review the entire change, including dependencies, scripts and workflows. Apply the exact `release` label before merging. The repository owner must personally merge the reviewed PR with the label still present. A later label cannot trigger a release. A direct push, an external fork or a different merger does not qualify.
3. Leave the enrolled Mac awake with the coordinator user logged in. GitHub-hosted machines compile the app and package the disk image. The private signing job on the enrolled Mac verifies the incoming ARM64 app, signs its Computer Use helper and the app with the pinned identity, and removes its temporary copies. It needs local scratch space and no network volume. Its LaunchAgent scans closed PRs and replays label history, including merges missed while offline. It reserves an unpublished draft for the exact merge commit and dispatches the hosted x64 and separate private Apple silicon workflows. Monitor Actions and the Mac coordinator log. Keep the draft, title and assets intact during recovery. Before enabling the coordinator after a hosted release, use its dry run to confirm it recognizes previously published merges.
4. After all four installers pass verification, the Mac publishes once, checks the tag and latest release and downloads all thirteen public assets again. Confirm completion in its log and on the [release page](https://github.com/evanq123/orca-extended/releases). A failed check leaves work pending for inspection. For a hosted outage, inspect the run and rerun failed jobs only. The coordinator resumes that run.

For verification before merging, dispatch **Fork release** on the PR’s `release/` branch with `verify_only=true`, the PR number and the full current head SHA for `revision`. Leave the tag, version and draft ID empty. Confirm all four verification jobs pass, including the Linux desktop asset build and startup size checks. Installer packaging and publication jobs must be skipped. A new push needs a fresh run.

For a hosted build rehearsal, select **Actions → Fork release → Run workflow** on `fork/stable`. Supply the approved PR number, full merge SHA, tag and desktop version from the coordinator dry run. Leave the draft ID empty. This builds without uploading. For a four-platform release, only the coordinator supplies a draft ID and publishes the verified assets. The public workflow has no access to signing credentials. Use the private workflow’s verification mode to rehearse the complete Apple silicon signing and packaging path. Keep automated publication disabled while rehearsing a qualifying PR.

### Tags, versions and downloads

The UTC reservation date and daily iteration identify a release, for example `v2026.12.27.1.orca.1.4.323`. Month and day are two digits. The positive daily counter has no leading zero and advances across upstream changes. Desktop installers and the Linux update feed use `YYYY.M.monthlyRevision`. The monthly revision starts at 1 and increases through the month, with `2026.12.3` as the exclusive lower bound. The first new December build could therefore be `2026.12.4`. A retry retains both identifiers.

`fork-release.json` contains the full `tag`, desktop `version`, stable `upstream`, exact merge `commit`, `daemonProtocolVersion` and `files` entries for four installers, the Linux server archive, its checksum list, its installer and the Apple silicon update ZIP with name, byte size and base64 SHA-512. Download `SHA512SUMS` and the installers from the same release. On macOS run `shasum -a 512 -c orca-macos-arm64.dmg.sha512` beside the Apple silicon image and checksum.

Fork builds default to notifying before downloading. Turn off checks for local experiments you want to keep. Linux x64 AppImage updates use the Linux updater. On Apple silicon, choose **Check for Updates**, download the update and choose **Restart** when ready. Orca checks the signed ZIP against the dated manifest and passes it to Squirrel.Mac for signature verification and installation. The release coordinator publishes `latest-mac.yml` and `orca-macos-arm64.zip` alongside the DMG. Clients predating this feature need a one-time manual upgrade. Older releases without the ZIP and feed retain the manual DMG path. Install manually on Windows and Intel macOS. The Windows x64 installer is unsigned. The Intel image uses ad-hoc signing and Apple silicon uses a persistent self-signed identity. Apple has not notarized either Mac build. Keep OS security protections enabled.

### Standalone Linux x64 server

The supervised, unmanaged standalone Linux x64 server checks this fork for stable updates. It uses the monthly version in the dated manifest and verifies the archive against both the manifest and `orca-server-sha256sums.txt`. Releases without the server archive leave the installation unchanged. Automatic installation defaults on after the server is quiet. The server switch takes precedence over desktop preferences, and an existing explicit opt-out is respected. Team policy, update delays, terminal admission and rollback still apply. App-hosted and externally managed services keep their existing installation path.

Download `install-orca-server.sh` from the same fork release, verify its SHA-512 against `SHA512SUMS` and run it with `--version` followed by the full dated tag to select that release. The verify-only workflow builds and exercises the archive against an isolated profile without uploading it. Use the matching private coordinator revision before approving publication.

The mobile source tree follows the pinned upstream release exactly. Keep fork features in desktop and server code, retain protocol compatibility with stock clients and compare `git diff v1.4.329 -- mobile/` before submitting an upstream merge.

### Hosted x64 release when Apple silicon is unavailable

This is an explicit exception for Linux x64, Windows x64 and Intel macOS. The normal coordinator still requires all four installers. Leave Apple silicon users on the last signed release and link it in the new release notes.

1. Verify the release PR as usual. Confirm the coordinator has no active transaction or draft and pause its automatic pickup before the owner merges with the `release` label. Keep it paused until publication has been verified.
2. As the owner, create an unpublished, stable draft targeting the full merge commit on `fork/stable`. Use the same date and version rules above. Name it `Orca <version> (<tag>, PR #<number>)`. Start the body with `**Hosted x64 release.**` and describe available installers, signing and the previous Apple silicon release.
3. Run **Fork release** manually on that exact stable revision with the PR, merge commit, tag, version, draft ID and `publish_hosted` enabled. Keep `verify_only` off. Only this mode publishes from GitHub Actions. The workflow checks the owner merge, draft, three build jobs and assets, creates a manifest covering the three installers and three server files plus checksums, then verifies all nine public downloads.
4. On failure, inspect the release and the failed job before retrying. Reuse the original run and draft for unpublished assets. Never overwrite mismatched files. If the release is already public, recheck the public downloads separately. Resume normal coordination once the release points to the approved merge and all checks pass.

## External Harness & Model Catalog Contract

In **Settings → Agents**, use upstream custom ACP or CLI registration for additional programs. Use the dedicated OpenClaude, OpenCodex and OpenMuse entries for launcher catalog discovery, provider-specific permissions and session recovery. A custom ACP entry discovers models through a session and cannot replace an existing provider’s saved identity.

These launcher contracts work with any compatible configured endpoint.

- **`openclaude` and `opencodex`**:
  - Model discovery: `<cmd> --orca-models-json` returning `{ selected?: string, models: [{ id, name?, context_window?, available?, kind?, fast_mode?, reasoning?: { default?, options? } }] }`.
  - Native ACP chat: `<cmd> --acp [--model <id>] [--fast]`.
  - For Fast mode, advertise `fast_mode: true` only on eligible models. The launcher must support `--fast` for both terminal and ACP starts and recheck the selected model before forwarding. Missing or malformed capabilities leave Fast unavailable. Older launchers still work without this flag.
  - Run `orca agent models --agent opencodex --json` on the execution host and look for `supportsFastMode: true`. Supply the exact ID with `--model` when requesting `--fast`. Model availability, billing and actual speed depend on the provider. `--effort` selects reasoning independently.
  - Config/home env vars: `OPENCLAUDE_HOME` (default `~/.openclaude`), `OPENCODEX_HOME` (default `~/.opencodex`), `OPENCLAUDE_PLUGINS` (platform path-delimiter-separated local plugin directories), `OPENCODEX_INSTRUCTIONS`.
- **DeepSeek Harness** uses `dsh acp` for native chat. Local wrappers must forward trailing `--patch` arguments to the ACP profile.
- **Mistral Vibe**:
  - Uses native `vibe-acp` and `VIBE_HOME` (default `~/.vibe`).
- **Optional external catalog override for ACP harnesses** (`opencode`, `opencode2`, `qwen-code`, `hermes`, `dsh`, `mistral-vibe`):
  - Set `ORCA_MODEL_CATALOG_FILE=/path/to/catalog.json` (and optionally `ORCA_EXTERNAL_CATALOG_AGENTS=opencode,dsh,...` to scope to specific agents) to probe those wrappers with `--orca-models-json` and watch the catalog file for refreshes.

### Exact reasoning effort in a new terminal

An external launcher that accepts integer `--effort` arguments can return the following model row from `--orca-models-json`. The launcher sets `numeric_terminal_effort` only when both its request path and the endpoint preserve the exact integer.

```json
{
  "id": "example",
  "numeric_terminal_effort": true,
  "reasoning": {
    "default": "high",
    "options": { "none": {}, "low": {}, "high": {} },
    "range": {
      "min": 1,
      "max": 100,
      "step": 1,
      "disabled": 0,
      "default": 75,
      "presets": { "none": 0, "low": 50, "high": 75 }
    }
  }
}
```

Choose **Terminal** in the model picker. Use the slider, number field or presets. Zero disables thinking. Positive values measure effort independently of token counts. Orca remembers explicit picks by host, agent and model. The terminal executable must confirm the range at launch. Changing to Chat uses the client's native choices. An old wrapper, a separate Qwen Chat command or an incomplete range cannot enable the slider. Update the launcher on the execution host and refresh discovery after changing capabilities.

### OpenMuse

OpenMuse is a separate provider for a configured model endpoint. Install `openmuse` on each execution host, run `openmuse install` and confirm that `openmuse --orca-models-json` lists the intended routes. Select **OpenMuse** in Settings → Agents. Leave the official Muse provider configured separately. OpenMuse runs `openmuse serve` for native MSP Chat and `openmuse` for Terminal. No ACP installation or Meta login is required. On remote hosts, update the host before launching or resuming OpenMuse.

Use `orca agent models --agent openmuse --json` to check the picker. Model and effort overrides use `--model` and `--effort`. Use exact visible generation IDs from the configured endpoint. The launcher does not filter catalog entries by license. The wrapper owns its installation, credentials and isolated session home. An official Muse session cannot be resumed as OpenMuse.

### Terminal overrides for DeepSeek Harness and OpenCode 2

Stock `dsh` and `opencode2` support model selection in Chat. DSH accepts the native `default` and `none` effort choices. Supply the exact model ID from the picker, including any JSON tuple. OpenCode 2 requires `--model` with `--effort`. The separate `opencode` agent keeps its native CLI and configuration overlay behavior.

To use `--model` or `--effort` in a fresh terminal, set **Command** on the execution host to a compatible wrapper, for example `harness-dsh tui .` or `opencode2 --standalone`. Enable external catalogs for the intended wrappers, for example with `ORCA_EXTERNAL_CATALOG_AGENTS=dsh,opencode2`. Use a PATH name or a quoted absolute executable path. Leave shell pipelines and extra routing logic in a dedicated script that forwards the listing and launch arguments.

Orca checks the terminal executable with `--orca-models-json` when an override is requested. The optional top-level capability uses two booleans. Each requested flag must be explicitly enabled.

```json
{
  "capabilities": { "terminal_launch": { "model": true, "effort": true } },
  "models": [{ "id": "[\"llm\",\"example\"]", "name": "Example" }]
}
```

A separate **Chat executable** can supply the picker without enabling terminal flags. Missing, malformed or unsupported capabilities leave ordinary Chat and Terminal launches available. For remote launches, use an updated Orca server running on the execution host. A local probe cannot authorize flags in an SSH or WSL terminal running elsewhere.

### Separate Qwen and DeepSeek Chat from terminal commands

In **Settings → Agents**, select the execution host and expand each agent. Leave **Command** at its terminal default. Set **Chat executable** to a dedicated program name on that host's PATH or its full unquoted path, including spaces if needed. Use a stable installation directory outside versioned releases. For example, install the harness binaries under distinct names:

```sh
# Run from the directory containing the downloaded harness executables.
mkdir -p "$HOME/.local/bin"
install -m 755 ./qwencode "$HOME/.local/bin/harness-qwen"
install -m 755 ./dsh "$HOME/.local/bin/harness-dsh"
```

| Agent            | Terminal default | Chat executable             | Chat invocation      |
| ---------------- | ---------------- | --------------------------- | -------------------- |
| Qwen Code        | `qwen`           | `~/.local/bin/harness-qwen` | `harness-qwen --acp` |
| DeepSeek Harness | `dsh-tui .`      | `~/.local/bin/harness-dsh`  | `harness-dsh acp`    |

Do not include arguments in the new field. Orca adds the ACP arguments, including any DeepSeek `--patch` options. Older clients used `dsh --profile acp`. The fork sends `dsh acp` and requires no legacy dispatch script. A missing configured executable fails the chat launch. Reset restores Qwen's existing Command fallback and DeepSeek's independent `dsh acp` default. Older hosts without this setting must be upgraded to display the field.

For the harness picker, start the Orca host with `ORCA_EXTERNAL_CATALOG_AGENTS=qwen-code,dsh` (merge with any other selected agents). Optionally set `ORCA_MODEL_CATALOG_FILE` to watch an existing catalog. If using portable mode, make `LLM_HARNESS_HOME` available to the harnesses in both discovery and Chat. Finder does not read terminal shell startup files. Supply these variables in the launcher's environment or use dedicated executable scripts that set the home and forward every argument unchanged.

**macOS smoke check** — With system and harness CLIs installed, record `command -v qwen dsh dsh-tui` in a terminal. Run each dedicated executable with `--version` and `--orca-models-json`. Refresh Agents, open a new Chat for each, compare the picker to the JSON, then send a short prompt. Check that ordinary shell lookups and Orca's CLI launches still use the original commands. Temporarily enter a nonexistent Chat path and confirm a new Chat fails instead of starting the system agent. Restore the dedicated path. Use a disposable profile for this exercise.

## Provider usage dashboards

Open **Settings → Stats & Usage → Usage Analytics** on the local desktop and choose **Claude**, **Codex**, **Grok** or **Antigravity**. Each provider has separate history, account links, paired-machine consent and clearing controls. For Claude and Codex, **Usage tracking** controls the selected transcript scanner. When enabled, it can backfill available local usage for the past 12 months. **Overview** groups token totals by UTC day, model, reasoning effort, service tier, account, machine, project or agent. Choose a chart bar or a table row to narrow the results. For Codex, cached input and reasoning output are already included in input and output. API cost estimates use known token prices. They do not measure subscription charges.

For Claude Code, input includes fresh tokens, cache reads and cache writes. One-hour writes are part of all writes. A streaming response is counted once, including later token corrections. The dashboard shows speed and effort when available. Claude Code does not provide a separate reasoning token count here. The CSV uses aliases for private identifiers.

For **Grok** and **Antigravity**, turn on **Usage tracking** on each source computer. Tracking starts off. The first local dashboard read after opt-in imports up to 12 months of saved usage before tracking began. Existing installations use their recorded start time or the earliest live record, whichever came first. The import uses completed turns in Grok’s local `usage.json` and completed planner responses in Antigravity’s [local transcript](https://antigravity.google/docs/cli/statusline/). Antigravity includes Orca’s isolated chats and managed homes. An earlier import that missed these folders is extended once at the original cutoff. Clearing history prevents this repair. The import ignores mirrored records, skips inconsistent totals and leaves unavailable accounts and projects unattributed. The worker reads the files locally and saves counters and metadata only. The dashboard flags incomplete imports. Individual files over 64 MiB are skipped and each import is limited to 250,000 records.

Choose **Source** to separate saved history from new Orca Chat prompts. One prompt can generate several Antigravity responses. Saved responses use input plus output for total tokens. Their cache reads can exceed input and are shown separately. Missing counts appear as dashes in the dashboard and empty CSV cells. Token records cannot reconstruct missing quota or reset readings. Disabling tracking stops collection and sharing. Enabling it again does not import the intervening activity. **Clear history** removes retained records and prevents another automatic import.

On a standalone `orcad` server set `ORCA_ACP_USAGE_HISTORY=antigravity,grok` in the server process environment before start, or specify only one provider. Leave it unset to disable both on that server. Clients cannot enable this remotely. Opt in separately on the receiving desktop under **Machines**. Only compatible paired clients can request summaries. On an opted-in standalone server the first compatible summary request starts the import. Earlier clients continue to receive live summaries only.

Grok uses observed credit windows, including weekly and monthly periods when reported. Antigravity keeps separate model pools. The dashboard uses existing CLI quota observations, saved counters and explicit ACP prompt results from the unmodified runtime. It never submits a hidden prompt or reads Google credentials. See [Google’s usage commands](https://antigravity.google/docs/cli/commands/usage/). WSL quota readings are excluded. Unsupported sign-in methods can leave quota history empty.

**Limits** uses successful quota readings already available to Orca. Claude Code may report 5-hour, weekly, Fable weekly and monthly windows. History adds no provider requests. API-key billing does not generate subscription percentages. The first run imports available points from the existing chart cache. Missing history cannot be reconstructed. Projections require fresh observations in the same account and reset window. Concurrent models share account limits. Unknown identities and incomplete readings remain visible.

**Machines** lets you opt in to caching summaries from each paired host with tracking enabled for that provider. The dashboard refreshes when opened, while visible and on reconnection. An older host needs an update before it can sync. **All machines** counts copied usage once and shows the freshest reading for a shared reset. If only part of a remote aggregate overlaps known activity, the combined view excludes that aggregate and flags incomplete totals. Select the individual host to see its full summary.

Each machine retains up to 12 months of dashboard history. Remote summaries include opaque fingerprints for matching events and accounts. Session details, project paths, credentials and transcripts stay on the originating host. Use **Account links** to associate different fingerprints for the same account. Turning sync off or removing a pairing clears its local cache. **Clear history** clears the selected provider’s dashboard on this computer, disables its remote sync and prevents reimport of older local records. It leaves source transcripts, original analytics and other computers unchanged.
