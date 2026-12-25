# Remote DSH

Turn the SSH hosts this machine can reach into remote DeepSeek Harness sessions, listed and clickable inside Settings.

## The page

**Settings → Remote DSH** lists one card per computer, and the **Remote DSH** chip under the composer opens the same list in a dialog, so a remote session can be started without leaving the conversation. Each card collapses to a single row — name, state, DSH version — and expands to the facts and actions for that host. Connected and failed hosts sort to the top, and a filter appears once there are more than six hosts.

The list comes from two places:

1. every `Host` alias in `~/.ssh/config` (the page reports the exact path it read, and shows a warning when the file is missing or unreadable);
2. hosts added on the page, which are kept in `$DSH_HOME/remote-dsh/hosts.json` — a host you connected to once stays in the list even when it has no `~/.ssh/config` entry.

**Forget** removes a page-added host from the list; it never edits `~/.ssh/config`. A host that comes from the config file stays in the list and cannot be forgotten there.

## What a card shows

Collapsed: state (`idle`, `starting`, `connected`, `failed`), the remote DSH version once known, and a one-click **Connect** / **Stop**.

Expanded:

- **This machine** — the version this GUI runs, or the reason it cannot be read.
- **Remote machine** — the version found over SSH, or "DSH is not installed".
- **Installed via** — npm global package, pnpm global package, Homebrew cask, the DeepSeek Harness app (DMG), or an unrecognised install, with its path.
- **SSH** — reachable or failed, with the SSH error text when it failed.
- **Status sentence** — both versions match, the remote is older (and connecting updates it), this machine is older (with **Update this machine**), or not checked yet.
- **Forwarded URL** — the `http://127.0.0.1:<port>/?token=…` address with **Open remote GUI** and **Copy URL**.
- Actions — **Connect**, **Check**, **Update remote**, **Update this machine**, **Stop all DSH on that machine**, **Stop**, **Forget** (page-added hosts only). Updating this machine asks for confirmation first, because it replaces the installation you are using; stopping everything on a machine asks too, because it also ends sessions this plugin did not start.

**Connect never installs anything.** A host without DSH is reported as "DeepSeek Harness is not installed on this device", with the install commands that machine's detected package managers can run, and Connect stays out of the way until you install it there.

**Updates follow the installation route.** A global npm or pnpm package is updated through that manager (the published version is resolved first, so a newer prerelease is never replaced by an older stable). A Homebrew cask is updated with `brew upgrade --cask <cask>`. An app-bundle install reports that the app's own updater owns that copy instead of trying to replace files inside the bundle.

Opening a card checks the host once if it has never been checked; after that the cached result is shown instantly. A failed action opens the card so its error is visible instead of failing silently on a collapsed row. The dialog traps focus, closes on Escape or a backdrop click, and returns focus to the chip. The page refreshes the list every eight seconds, which re-reads `~/.ssh/config` and the cache but never runs SSH, so editing the config file shows up without pressing anything.

## How a connection is built

1. The remote login shell is probed for `dsh --version`, trying the plain PATH first, then `bash -lc`, then an `env PATH="<toolchain dirs>:$PATH" sh -c` wrapper (latest nvm node, `~/.local/bin`, npm-global, yarn, bun, volta, asdf shims, pnpm), then `sh -lc` and `zsh -lc`, because a non-interactive SSH session usually misses the shell profiles that put `dsh` on `PATH`.
2. When the remote DSH is missing, or older and an update was allowed, that machine's own `npm` (falling back to `pnpm`) installs `@deepseek-ai/dsh@latest`.
3. `dsh --profile web --no-open --port 0` starts there; its `dsh web:` line supplies the OS-assigned port and the launch token.
4. A free loopback port on this machine is forwarded to that remote port, and the card offers `http://127.0.0.1:<port>/?token=…`.

The address exchanges the remote launch token for the remote GUI's signed cookie and then runs that machine's agent, tools, credentials, and workspace. The tunnel and the remote process survive until **Stop**, plugin unload, or Harness exit; the remote DSH is a child of the SSH session, so it ends with it.

## Sync bundle

Each expanded host card carries a **Sync plugins to `<host>`** block below its action row. The selection is a manifest of versioned references, not copied sources:

- **Homebrewed** — every plugin installed with `link:`/`file:` is inspected with git: repository URL, current commit, branch, and whether the working tree is dirty. Only git-backed plugins can be selected. Uncommitted changes are flagged, and a plugin with no `origin` is listed as not under version control.
- **Registry** — plugins from npm are recorded as `name@version` only.
- **Settings** — the profile patch can be included with its own checkbox.
- **Options** — every plugin that configures entries in that patch gets an *options* checkbox. Unchecking it drops those entries from the bundle and, at install time, keeps the host's own entries for that plugin while the rest of the patch is applied. That is how one machine can keep a different theme.

**Export bundle** writes `manifest.json`, `README.md`, and optionally `settings/cordis.patch.yml`; **Sync to this host** exports and then installs for that machine: it clones or fast-resets each recorded commit into `~/.dsh/remote-dsh/repos/<name>`, runs `dsh plugin --profile web add` for it, appends the bundle name to that profile's list, installs selected registry plugins, and applies the settings patch with a `.bak` of the previous file. Plugins load on that machine's next `dsh` start.

The sync is incremental. A preflight reads the profile manifest, each repository's head, and the host's patch; plugins already installed at the exported commit and a patch whose merged content is byte-identical are reported as unchanged, with no clone, no `dsh plugin add`, and no settings upload. A second sync of an unchanged bundle therefore finishes after that single preflight.

**Pull from this host** reverses the direction. It reads the host profile, resolves each linked plugin's repository and current commit, and matches them to local checkouts by repository URL: an identical commit is reported unchanged, a fast-forwardable checkout is merged to the host commit, a checkout with uncommitted changes is reported as a conflict and left untouched, and a plugin that exists only on the host is cloned into the pull folder (`Documents_shared/Projects/Fun_projects/Deepseek_harness/Pulled` here, or `DSH_PULL_DIR`). Registry plugins are compared by version and only reported. With the settings box checked the host's patch is merged into the local one, preserving local entries for plugins whose options are unchecked, with a `.bak-pull` backup.

**Session records and reattach.** Each Web Host writes
`$DSH_HOME/remote-dsh/run/<pid>.json` once the listener origin and the
connection's authenticated URL are available (retrying until then) and removes
it on dispose. The file is mode 0600 because the URL embeds a launch token. The
local plugin lists that directory over SSH, checks every pid with `kill -0`,
and offers *attach* by opening a local tunnel to the recorded port and reusing
the recorded token, so reattaching does not need a new token. Killing a session
sends `kill <pid>` and removes its record.

**Detach handover.** The detach route refuses when the process is already
persistent ($TMUX, $INVOCATION_ID or ppid 1) and requires `confirm: true`. It
spawns a detached `/bin/sh` that waits for the current pid to exit, then runs
`node <cli> --profile <profile> --no-open --port <port>` in a retry loop
redirected to `$DSH_HOME/remote-dsh/logs/detach-<port>.log`, and the current
process exits after 1.2 s. The successor is reparented, so it reports itself as
persistent, writes its own record, and serves the same origin; the page
reconnects with the persisted cookie. The default stays ephemeral: without a
detach, ending the process ends the session.

If a clone fails for authentication, the result names it: **GitHub key is not present on `<host>`** (or not authorised for that repo), and the fix is a deploy key for the private repository, or an SSH key registered to the account on that machine.

## Agent tool

`remote_dsh` performs the same operations from the conversation: `list`, `check`, `connect`, `disconnect`, `remember`, `forget`, `updateRemote`, `updateLocal`. `connect` returns the same URL, and it only updates another machine when `autoUpdateRemote` is true.

## Limits

- One dedicated remote instance per host. A remote GUI you already run is left untouched, because its launch token cannot be read from outside that process; the plugin starts its own instance on an OS-assigned port instead.
- The tunnel binds `127.0.0.1` on this machine only; nothing becomes reachable from the network.
- SSH must succeed without a prompt. Keys or an agent must satisfy the connection, and running `ssh <host>` once yourself settles an unknown host key.
- Updates replace the global `@deepseek-ai/dsh` package but restart nothing. A remote GUI started before an update keeps the old code; this process keeps its own until `dsh` restarts.
- Session and probe state are in memory. A Harness restart clears the list's statuses (the hosts remain) and kills the tunnels.
