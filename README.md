# Remote DSH

A DeepSeek Harness bundle that turns the SSH hosts you already have into clickable remote Harness sessions.

Click the **Remote DSH** chip under the composer in any conversation, or open **Settings → Remote DSH**. Pick a computer from the list and press **Connect**. The plugin checks the DSH installed there, starts a Web session on that machine when needed, and tunnels it back to a local address you can open in a tab — a full remote Harness in your local browser.

The chip opens the same page in a dialog, so you can start a remote session without leaving the conversation.

## What the page shows

- Every `Host` alias from `~/.ssh/config`, plus hosts you add on the page (stored in `$DSH_HOME/remote-dsh/hosts.json`). The list is filterable once it grows past a handful of hosts; starred hosts sort first, then hosts with a live or failed session. Star a host with the ☆ in its row — favorites are stored next to the page-added hosts and survive restarts.
- For each host: its session state, the DSH version found there, and how it compares with this installation.
- Expanded details: this machine's version, the remote version, SSH reachability, how DSH is installed there (npm, pnpm, Homebrew cask, or the DeepSeek Harness app) with its path, the forwarded URL with **Open** and **Copy**, and the actions — **Connect**, **Check**, **Update remote**, **Update this machine**, **Stop all DSH on that machine**, **Stop**, **Forget**.

The page never runs SSH by itself: **Check** and **Connect** do, and the 8-second refresh only re-reads the list and the cached probe results.

## How a connection is built

1. The remote login shell is probed for `dsh --version`, trying the plain PATH, then `bash -lc`, `sh -lc`, and `zsh -lc`, because non-interactive SSH sessions usually miss the shell profiles that put `dsh` on `PATH`.
2. When the remote DSH is missing, or older and you allowed an update, its own `npm` (falling back to `pnpm`) installs `@deepseek-ai/dsh@latest`.
3. `dsh --profile web --no-open --port 0` starts on that machine; the `dsh web:` line gives the OS-assigned port and the launch token.
4. A free loopback port on this machine is forwarded to that remote port; the page offers `http://127.0.0.1:<port>/?token=…`.

Open that address in a tab: it exchanges the remote launch token for the remote GUI's own signed cookie and runs that machine's agent, tools, and workspace. The tunnel and the remote process live until **Stop**, plugin unload, or Harness exit.

## Sync bundle

The page ends with a **Sync bundle** section. Every plugin has a checkbox, split into **Homebrewed** (locally developed, `link:`-installed) and **Registry** (npm) groups, plus a checkbox for the settings patch; **All**/**None** toggles each group. **Export bundle** copies the checked items into a folder — by default `<projects>/Deepseek_harness/Plugins` — together with:

- `manifest.json`: the exact bundle order, the selected homebrewed plugins, the selected registry plugins with versions, and the exported files;
- `README.md`: a human-readable summary;
- `homebrewed/<name>/`: the plugin sources, without `node_modules` or VCS metadata (dependencies are reinstalled at the destination);
- `settings/cordis.patch.yml`: the profile patch layer.

Registry plugins are only *recorded*, by `name@version`, as you asked. Credentials, `.env` files, session logs, and storage are never exported. The sidebar entry beside Settings is an **SSH** wordmark, so the entry is recognisable at a glance.

Pushing a bundle to an SSH host and installing it there is the next step; the export is the transferable artifact for it.

## Agent tool

`remote_dsh` exposes the same operations to the agent: `list`, `check`, `connect`, `disconnect`, `remember`, `forget`, `updateRemote`, `updateLocal`. It never upgrades another machine unless `autoUpdateRemote` is true.

## Limits

- One dedicated remote instance per host: an already-running remote GUI is left alone, because its launch token is not discoverable from outside that process. **Stop all DSH on that machine** exists for the cleanup case; it stops every `dsh --profile web` process there, including ones this plugin did not start (the Desktop app itself keeps running).
- The tunnel binds `127.0.0.1` on this machine only.
- SSH must work without a prompt (`BatchMode=yes`); running `ssh <host>` once yourself also settles the host key.
- Updates replace the global `@deepseek-ai/dsh` package on the chosen machine but restart nothing: a running GUI keeps its code, and this process keeps its own until you restart `dsh`.

See [docs/DETAIL.md](docs/DETAIL.md) for the long form.
