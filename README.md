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

1. The remote login shell is probed for `dsh --version`, trying the plain PATH, then `bash -lc`, then a PATH wrapper that prepends the usual toolchain dirs (latest nvm node, `~/.local/bin`, npm-global, yarn, bun, volta, asdf shims, pnpm), then `sh -lc` and `zsh -lc`, because non-interactive SSH sessions usually miss the shell profiles that put `dsh` on `PATH`.
2. When the remote DSH is missing, or older and you allowed an update, its own `npm` (falling back to `pnpm`) installs `@deepseek-ai/dsh@latest`.
3. `dsh --profile web --no-open --port 0` starts on that machine; the `dsh web:` line gives the OS-assigned port and the launch token.
4. A free loopback port on this machine is forwarded to that remote port; the page offers `http://127.0.0.1:<port>/?token=…`.

Open that address in a tab: it exchanges the remote launch token for the remote GUI's own signed cookie and runs that machine's agent, tools, and workspace. The tunnel and the remote process live until **Stop**, plugin unload, or Harness exit.

## Sync bundle

Expand a host card and the **Sync plugins to `<host>`** block sits right below its action row, under Update. Plugins travel as versioned references, not copied sources: every homebrewed plugin must be a git repository with an `origin`, and the bundle records `repo @ commit` for each one. Registry plugins are recorded as `name@version`. Settings travel separately, as the profile patch.

- **Homebrewed** rows show the repo and short commit, and are flagged when the working tree has uncommitted changes. A plugin that is not under version control is listed but cannot be selected — push it to GitHub first.
- **Registry** rows are recorded only; nothing is copied.
- **Include the profile settings patch** adds `settings/cordis.patch.yml` to the bundle.
- Each group has **All**/**None**; only checked items go into the bundle.
- A plugin that has entries in the settings patch shows an **options** checkbox. It starts **unchecked**, so that plugin's options (for example the theme) stay as they are on the other machine; tick it to sync them. The harness settings patch itself syncs by default.
- **Export bundle** writes the bundle to the folder shown under the button; **Sync to this host** exports and installs in one step for that machine.

**Sessions on a host.** Every running Web Host publishes a launch record to
`$DSH_HOME/remote-dsh/run/<pid>.json` (owner-only, 0600) with its port, start
time, transport and launch URL. The host card reads that folder over SSH, keeps
only live processes, and lists them with **attach** (opens a tunnel to that
session with its recorded token) and **kill**. **Create a new session** is the
existing **Connect** action; **kill all** stops every `--profile web` process on
that machine.

**Detach.** In a Web GUI that was started over SSH, the bottom-left bar reports
`remote ephemeral session`. Choosing **detach** starts a detached successor that
waits for the current process to exit and then relaunches the same profile on
the same port in place; this tab reconnects automatically. After that the bar
reads *session is detached, you can close the harness and it will still work*
and offers **reattach**. Detach restarts the server, so any running turn ends;
without detaching, killing `dsh` still kills the session (the default).

**Pull from this host** is the other direction: it reads that machine's profile, matches its linked plugins to local checkouts by repository URL, fast-forwards the ones that are behind (a dirty local checkout is reported and left alone), clones any plugin that is not here into the pull folder, reports registry version differences, and — when the settings box is checked — merges that machine's patch into this one, keeping the local entries for any plugin whose options you unchecked.

The install step:

1. each git plugin is cloned into `~/.dsh/remote-dsh/repos/<name>` (or `git fetch` + hard reset to the recorded commit when it already exists there),
2. it is installed into that host's Web profile with `dsh plugin --profile web add <path>` and appended to that profile's bundle list,
3. selected registry plugins are installed by `name@version`,
4. the settings patch is copied only when it was exported and selected, keeping the remote's previous file as `.bak`.

The commit is pinned and the sync is incremental: before doing anything it reads the profile manifest, each repository's current commit, and the merged settings patch, then skips every plugin already installed at that commit and every settings file whose merged content is unchanged. Syncing twice only reports "unchanged" instead of cloning and reinstalling again. A failure caused by missing credentials is reported explicitly: **"GitHub key is not present on `<host>` or is not authorised for `<repo>`"**, which means that machine needs a deploy key (or an SSH key registered to GitHub) before the clone can succeed. New plugins load when that machine's `dsh` restarts, so the result says so.

## Agent tool

`remote_dsh` exposes the same operations to the agent: `list`, `check`, `connect`, `disconnect`, `remember`, `forget`, `updateRemote`, `updateLocal`. It never upgrades another machine unless `autoUpdateRemote` is true.

## Limits

- One dedicated remote instance per host: an already-running remote GUI is left alone, because its launch token is not discoverable from outside that process. **Stop all DSH on that machine** exists for the cleanup case; it stops every `dsh --profile web` process there, including ones this plugin did not start (the Desktop app itself keeps running).
- The tunnel binds `127.0.0.1` on this machine only.
- SSH must work without a prompt (`BatchMode=yes`); running `ssh <host>` once yourself also settles the host key.
- Updates replace the global `@deepseek-ai/dsh` package on the chosen machine but restart nothing: a running GUI keeps its code, and this process keeps its own until you restart `dsh`.

See [docs/DETAIL.md](docs/DETAIL.md) for the long form.
