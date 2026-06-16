# Browser Agent

A local Chrome side-panel extension plus WebSocket server for running OpenCode tasks in configured frontend project directories.

## Structure

```text
apps/server      Local WebSocket server and OpenCode runner
apps/extension   Chrome Manifest V3 side-panel extension using React, Tailwind, and shadcn-style components
packages/shared  Shared protocol and model types
```

## Setup

Install dependencies:

```bash
npm install
```

Create local config from the example:

```bash
cp browser-agent.local.example.json browser-agent.local.json
```

Edit `browser-agent.local.json` for your machine:

```json
{
  "extensionDir": "/path/to/chromeExtensions/browser-agent",
  "projectRoot": "~/projects/",
  "serverPort": 3877,
  "activeAgentRunner": "opencode",
  "opencodeBin": "opencode",
  "opencodeModel": "openai/gpt-5.5",
  "opencodeVariant": "medium",
  "opencodeAgent": "browser-agent-task",
  "claudeBin": "claude",
  "claudeModel": "sonnet"
}
```

`browser-agent.local.json` is ignored by git and should contain machine-specific
paths and preferences.

Config fields:

| Field | Description | Default |
| --- | --- | --- |
| `extensionDir` | Folder where `npm run dev` copies the built unpacked extension. Required for `npm run dev` and `npm run copy:extension`. | none |
| `projectRoot` | Initial directory shown when adding projects in the side panel. | `~/` |
| `serverPort` | Local WebSocket port used by the server and extension build. | `3877` |
| `activeAgentRunner` | Agent CLI used for new tasks. Use `opencode` or `claude`. | `opencode` |
| `opencodeBin` | OpenCode executable name or path. | `opencode` |
| `opencodeModel` | Model passed to `opencode run --model`. Omit to use OpenCode's default. | none |
| `opencodeVariant` | Variant passed to `opencode run --variant`. Omit to use OpenCode's default. | none |
| `opencodeAgent` | Agent name injected into OpenCode config and passed with `--agent`. | `browser-agent-task` |
| `claudeBin` | Claude CLI executable name or path. | `claude` |
| `claudeModel` | Model passed to `claude --model`. Omit to use Claude's default. | none |

Environment variables override matching local config values:

| Environment Variable | Overrides |
| --- | --- |
| `BROWSER_AGENT_EXTENSION_DIR` | `extensionDir` |
| `BROWSER_AGENT_PROJECT_ROOT` | `projectRoot` |
| `BROWSER_AGENT_PORT` | `serverPort` |
| `BROWSER_AGENT_AGENT_RUNNER` | `activeAgentRunner` |
| `OPENCODE_BIN` | `opencodeBin` |
| `OPENCODE_MODEL` | `opencodeModel` |
| `OPENCODE_VARIANT` | `opencodeVariant` |
| `OPENCODE_AGENT` | `opencodeAgent` |
| `CLAUDE_BIN` | `claudeBin` |
| `CLAUDE_MODEL` | `claudeModel` |

## Run Everything

Build the extension, copy it to `extensionDir`, and start the server:

```bash
npm run dev
```

Load the copied extension in Chrome:

1. Open `chrome://extensions`.
2. Enable Developer mode.
3. Click Load unpacked.
4. Select the folder configured as `extensionDir`.

Click the Browser Agent toolbar icon to open the native Chrome side panel.

## Run The Server Only

```bash
npm run dev:server
```

This starts only the local WebSocket server. Use this after the extension has
already been built and loaded.

The server listens on:

```text
ws://127.0.0.1:<serverPort>
```

Project config is stored in:

```text
~/.local/share/browser-agent
```

Task history is stored per project in the directory where the server is run:

```text
.browser-agent/projects/<project-id>.json
```

Each project JSON file contains the task list, task iteration/conversation
history, status, summaries, modified files, and runner session metadata.

## Build The Extension

Build and copy the extension to `extensionDir` without starting the server:

```bash
npm run copy:extension
```

Or build only to `apps/extension/dist`:

```bash
npm run build --workspace=@browser-agent/extension
```

Then load `apps/extension/dist` in Chrome:

1. Open `chrome://extensions`.
2. Enable Developer mode.
3. Click Load unpacked.
4. Select `apps/extension/dist`.

This is useful when you do not want to copy the build to `extensionDir`.

## Agent Runners

New tasks use `activeAgentRunner`. Existing tasks keep the runner they started
with. If you switch `activeAgentRunner`, Browser Agent will not continue older
tasks created with a different runner.

Use OpenCode:

```json
{
  "activeAgentRunner": "opencode"
}
```

The server runs OpenCode with:

```bash
opencode run --format json --dir <project-cwd> --dangerously-skip-permissions --agent browser-agent-task "<prompt>"
```

OpenCode settings can be configured in `browser-agent.local.json` or with
environment variables:

```text
OPENCODE_BIN=opencode
OPENCODE_MODEL=openai/gpt-5.5
OPENCODE_VARIANT=medium
OPENCODE_AGENT=browser-agent-task
```

The server injects the Browser Agent prompt through `OPENCODE_CONFIG_CONTENT` so target projects do not need their own `.opencode` config for the MVP.

Use Claude CLI:

```json
{
  "activeAgentRunner": "claude",
  "claudeBin": "claude",
  "claudeModel": "sonnet"
}
```

The server runs Claude with:

```bash
claude -p "<prompt>" --output-format stream-json --verbose --dangerously-skip-permissions --append-system-prompt "<browser-agent-prompt>"
```

## Development

```bash
npm run build
npm run typecheck
```

The extension uses the native Chrome side panel. It does not inject UI into the page DOM. The content script only collects optional current-page context when requested.
