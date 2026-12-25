/**
 * remote-dsh — Host half.
 *
 * Turns the SSH hosts this machine already knows into computable rows, and one
 * row into a DeepSeek Harness Web session this GUI can open in a browser tab:
 *
 *   1. list every `Host` alias from `~/.ssh/config` (plus hosts the user added
 *      on the page, kept in `$DSH_HOME/remote-dsh/hosts.json`),
 *   2. on request, probe the remote login shell for `dsh --version` — trying the
 *      plain PATH, then `bash -lc`, `sh -lc`, `zsh -lc`, because a
 *      non-interactive SSH session usually misses the shell profiles that put
 *      `dsh` on `PATH`,
 *   3. install or update the remote DSH with its own npm/pnpm when it is absent
 *      or older than this installation and an update was allowed,
 *   4. start `dsh --profile web --no-open --port 0` there and read the
 *      `dsh web:` line to learn the OS-assigned port and the launch token,
 *   5. forward a free loopback port on this machine to that remote port, and
 *      hand back `http://127.0.0.1:<local>/?token=<remote token>`.
 *
 * The remote token never leaves this process except in that returned URL, and
 * every HTTP route in front of it enforces Connection's browser trust fence and
 * session cookie. Nothing is written outside `$DSH_HOME` on either machine
 * except the global DSH package itself when an update was asked for.
 *
 * The engine below is exported so tests can drive it without a Cordis tree.
 */
import { createHash } from 'node:crypto'
import { spawn as nodeSpawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import { connect as netConnect, createServer } from 'node:net'
import { homedir, hostname } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { collectSshHosts } from './lib/ssh-config.js'

/** Stable Loader identity. */
export const name = 'remote-dsh'

/** Host capabilities this plugin needs. */
export const inject = ['tools', 'webServer', 'connection']

/** Browser-facing JSON API this plugin owns. */
const ROUTE_PREFIX = '/remote-dsh/api'
/** Maximum JSON request body in bytes. */
const BODY_LIMIT = 16 * 1024
/** SSH options every command shares: never prompt, never hang on connect, and reuse one connection. */
const SSH_BASE = [
  '-o', 'BatchMode=yes',
  '-o', 'ConnectTimeout=10',
  '-o', 'ControlMaster=auto',
  '-o', 'ControlPath=/tmp/dsh-remote-dsh-%C',
  '-o', 'ControlPersist=120',
]
/** Keep long-lived channels alive and detect a dead peer. */
const SSH_KEEPALIVE = ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3']
/** How long a remote DSH may take to print its URL (first run writes a profile). */
const ANNOUNCE_TIMEOUT_MS = 60_000
/** Bound on one version probe. */
const VERSION_TIMEOUT_MS = 30_000
/** Bound on one package installation. */
const UPDATE_TIMEOUT_MS = 15 * 60_000
/** How much recent stderr each session remembers for diagnostics. */
const LOG_TAIL = 4_000
/** First local loopback port tried for a tunnel. */
const DEFAULT_PORT_START = 3180
/** How many consecutive local ports are considered. */
const LOCAL_PORT_ATTEMPTS = 60
/** Remote command prefixes tried in order; '' means the login PATH already has dsh. */
const EXTRA_BIN_DIRS = '$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | sort -V | tail -n 1)/bin:$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.yarn/bin:$HOME/.bun/bin:$HOME/.volta/bin:$HOME/.asdf/shims:$HOME/.local/share/pnpm'
/** Wrapper for hosts whose dsh lives in an nvm/fnm/volta toolchain absent from the login PATH. */
const EXTRA_PATH_PREFIX = `env PATH="${EXTRA_BIN_DIRS}:$PATH" sh -c`
const PATH_PROBES = ['', 'bash -lc', EXTRA_PATH_PREFIX, 'sh -lc', 'zsh -lc']
/** Remote script that reports where `dsh` lives and which package managers exist. */
const LOCATE_SCRIPT = [
  'd="$(command -v dsh 2>/dev/null)"',
  'r=""; t=""',
  'if [ -n "$d" ]; then t="$(readlink "$d" 2>/dev/null)"; case "$t" in /*) r="$t";; "") r="$d";; *) r="$(dirname "$d")/$t";; esac; fi',
  'b="$(command -v brew 2>/dev/null)"; c=""',
  'if [ -n "$b" ]; then c="$("$b" list --cask 2>/dev/null | grep -i deepseek | head -n 1)"; fi',
  'printf "dsh=%s\\nreal=%s\\nnpm=%s\\npnpm=%s\\nbrew=%s\\ncask=%s\\n" "$d" "$r" "$(command -v npm 2>/dev/null)" "$(command -v pnpm 2>/dev/null)" "$b" "$c"',
].join('; ')

/**
 * pgrep pattern for Web Hosts; the bracket keeps pgrep from matching its own
 * command line and from parsing the leading "--profile" as an option.
 */
export const DSH_PROCESS_PATTERN = '([d]sh --profile web|[d]sh web|[d]sh-desktop-host.*--profile web)'

/**
 * Remote script that stops every `dsh --profile web` process and clears the
 * launch pid files. The pattern is assembled at run time so the script's own
 * command line never matches it.
 */
const KILL_SCRIPT = [
  `pat='${DSH_PROCESS_PATTERN}'`,
  'pids="$(pgrep -f "$pat" 2>/dev/null)"',
  'n=0',
  'if [ -n "$pids" ]; then n="$(printf "%s\\n" "$pids" | grep -c .)"; for pid in $pids; do printf "PID %s\\n" "$pid"; done; kill $pids 2>/dev/null; sleep 1; kill -9 $pids 2>/dev/null; fi',
  'rm -rf "$HOME/.cache/dsh-remote-dsh" "$HOME/.dsh/remote-dsh/run"',
  'printf "killed=%s\\n" "$n"',
].join('; ')

/** A host is an SSH destination, never a command line. */
const HOSTNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,199}$/
/** A DSH version as the CLI prints it. */
const VERSION_LINE = /^\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?)\s*$/m
/** Remote directory holding this plugin's launch pid files. */
const PID_DIR = '$HOME/.cache/dsh-remote-dsh'

/**
 * Keep the last `limit` characters of a growing log.
 * @param {string} text - the accumulated text.
 * @param {number} [limit] - characters to keep.
 * @returns {string} the tail.
 */
export function tail(text, limit = LOG_TAIL) {
  return text.length <= limit ? text : `…${text.slice(text.length - limit)}`
}

/**
 * Quote one string for a POSIX shell.
 * @param {string} text - the literal value.
 * @returns {string} a single-quoted shell word.
 */
export function shellQuote(text) {
  return `'${String(text).replace(/'/g, `'\\''`)}'`
}

/**
 * Whether a value is safe to pass as an SSH destination argument.
 * @param {unknown} value - candidate host name or alias.
 * @returns {boolean} true when the value is a plain destination.
 */
export function isSafeHost(value) {
  return typeof value === 'string' && HOSTNAME_PATTERN.test(value) && !value.startsWith('-')
}

/**
 * Split a version into comparable numeric and prerelease parts.
 * @param {string} value - a version such as `0.2.2-rc.3`.
 * @returns {{ core: number[], pre: string[] }} the parts.
 */
function versionParts(value) {
  const [core = '', pre = ''] = String(value).trim().split('-', 2)
  return {
    core: core.split('.').map((part) => Number.parseInt(part, 10)).map((part) => (Number.isFinite(part) ? part : 0)),
    pre: pre === '' ? [] : pre.split('.'),
  }
}

/**
 * Compare two versions by core numbers, then prerelease identifiers.
 * @param {string} left - first version.
 * @param {string} right - second version.
 * @returns {-1 | 0 | 1} negative when `left` is older.
 */
export function compareVersions(left, right) {
  const a = versionParts(left)
  const b = versionParts(right)
  for (let index = 0; index < Math.max(a.core.length, b.core.length); index += 1) {
    const difference = (a.core[index] ?? 0) - (b.core[index] ?? 0)
    if (difference !== 0) return difference < 0 ? -1 : 1
  }
  // A release is newer than any prerelease of the same core version.
  if (a.pre.length === 0 && b.pre.length === 0) return 0
  if (a.pre.length === 0) return 1
  if (b.pre.length === 0) return -1
  for (let index = 0; index < Math.max(a.pre.length, b.pre.length); index += 1) {
    const one = a.pre[index]
    const two = b.pre[index]
    if (one === undefined) return -1
    if (two === undefined) return 1
    if (one === two) continue
    const oneNumber = /^\d+$/.test(one)
    const twoNumber = /^\d+$/.test(two)
    if (oneNumber && twoNumber) return Number(one) < Number(two) ? -1 : 1
    // Numeric identifiers always have lower precedence than alphanumeric ones.
    if (oneNumber !== twoNumber) return oneNumber ? -1 : 1
    return one < two ? -1 : 1
  }
  return 0
}

/**
 * Read the port and launch token from the URL line a `dsh web` launch prints.
 * @param {string} text - accumulated stdout.
 * @returns {{ port: number, token: string, url: string } | null} the announcement.
 */
export function parseAnnouncedUrl(text) {
  const match = /dsh web:\s+(\S+)/.exec(text)
  if (match === null) return null
  let parsed
  try {
    parsed = new URL(match[1])
  } catch {
    return null
  }
  const token = parsed.searchParams.get('token') ?? ''
  const port = Number(parsed.port)
  if (!Number.isSafeInteger(port) || port <= 0 || token === '') return null
  return { port, token, url: match[1] }
}

/**
 * Classify one installation from the facts the locate script reports.
 *
 * The order matters: a macOS app bundle wins over the `node_modules` check
 * because its CLI launcher also names a JavaScript file inside the package, and
 * a Homebrew Caskroom path wins over npm because the cask may ship its own
 * runtime.
 * @param {{ dsh?: string, real?: string, npm?: string, pnpm?: string, brew?: string, cask?: string }} facts
 * @returns {{
 *   installed: boolean,
 *   channel: 'npm' | 'pnpm' | 'brew' | 'app' | 'unknown' | 'missing',
 *   installPath: string | null,
 *   tools: { npm: boolean, pnpm: boolean, brew: boolean },
 *   cask: string | null,
 * }}
 */
export function classifyInstallation(facts = {}) {
  const real = typeof facts.real === 'string' && facts.real !== '' ? facts.real : ''
  const tools = {
    npm: typeof facts.npm === 'string' && facts.npm !== '',
    pnpm: typeof facts.pnpm === 'string' && facts.pnpm !== '',
    brew: typeof facts.brew === 'string' && facts.brew !== '',
  }
  const cask = typeof facts.cask === 'string' && facts.cask.trim() !== '' ? facts.cask.trim() : null
  if (real === '') {
    return { installed: false, channel: 'missing', installPath: null, tools, cask }
  }
  if (/\.app\/Contents\//.test(real)) {
    return { installed: true, channel: 'app', installPath: real, tools, cask: null }
  }
  if (cask !== null || /Caskroom\//.test(real)) {
    return { installed: true, channel: 'brew', installPath: real, tools, cask }
  }
  if (/node_modules\/(?:@deepseek-ai\/dsh|[^/]*\.pnpm)/.test(real) || /pnpm\/global\//.test(real)) {
    const channel = tools.npm ? 'npm' : tools.pnpm ? 'pnpm' : 'unknown'
    return { installed: true, channel, installPath: real, tools, cask: null }
  }
  return { installed: true, channel: 'unknown', installPath: real, tools, cask: null }
}

/**
 * Compose the remote shell command for one script.
 * @param {string} prefix - a probe prefix such as `bash -lc`, or ''.
 * @param {string} script - the script to run in the remote login shell.
 * @returns {string} the command string handed to ssh.
 */
function remoteCommand(prefix, script) {
  return prefix === '' ? script : `${prefix} ${shellQuote(script)}`
}

/**
 * Split a profile patch layer into its preamble and its top-level entries.
 * @param {string} text - patch YAML.
 * @returns {{ preamble: string, blocks: string[] }}
 */
export function splitPatch(text) {
  const lines = String(text ?? '').replace(/\r\n?/gu, '\n').split('\n')
  const preamble = []
  const blocks = []
  let current = null
  for (const line of lines) {
    if (/^- /u.test(line)) {
      if (current !== null) blocks.push(current.join('\n'))
      current = [line]
    } else if (current !== null) {
      current.push(line)
    } else {
      preamble.push(line)
    }
  }
  if (current !== null) blocks.push(current.join('\n'))
  return { preamble: preamble.join('\n'), blocks }
}

/**
 * The plugin name one patch entry targets, read from its top-level `name:` line.
 * @param {string} block - one patch entry.
 * @returns {string | null}
 */
export function patchBlockName(block) {
  for (const line of String(block).split('\n')) {
    const match = /^\s{0,2}name:\s*(.+?)\s*$/u.exec(line)
    if (match) return match[1].replace(/^['"]|['"]$/gu, '')
  }
  return null
}

/**
 * Every plugin name a patch layer configures.
 * @param {string} text - patch YAML.
 */
export function patchNames(text) {
  return new Set(splitPatch(text).blocks.map((block) => patchBlockName(block)).filter((name) => name !== null))
}

/**
 * Remove the entries that configure the named plugins, keeping every other
 * entry and the preamble.
 * @param {string} text - patch YAML.
 * @param {readonly string[]} names - plugins whose options are not synced.
 */
export function filterPatch(text, names) {
  const drop = new Set(names)
  const { preamble, blocks } = splitPatch(text)
  const kept = blocks.filter((block) => {
    const name = patchBlockName(block)
    return name === null || !drop.has(name)
  })
  const parts = [preamble.trimEnd(), ...kept.map((block) => block.trimEnd())].filter((part) => part.trim() !== '')
  return `${parts.join('\n\n')}\n`
}

/**
 * Merge two patch layers: entries for the synced plugins come from the local
 * patch, while entries for every other plugin stay as the remote has them, so a
 * per-machine theme or other preference survives a plugin sync.
 * @param {string} localText - the bundle patch.
 * @param {string} remoteText - the host's current patch.
 * @param {readonly string[]} syncedNames - plugins whose options travel.
 */
export function mergePatches(localText, remoteText, syncedNames) {
  const local = splitPatch(localText)
  const remote = splitPatch(remoteText)
  const synced = new Set(syncedNames)
  const keptRemote = remote.blocks.filter((block) => {
    const name = patchBlockName(block)
    return name === null || !synced.has(name)
  })
  const localSynced = local.blocks.filter((block) => {
    const name = patchBlockName(block)
    return name !== null && synced.has(name)
  })
  const preamble = local.preamble.trim() !== '' ? local.preamble : remote.preamble
  const parts = [
    preamble.trimEnd(),
    ...keptRemote.map((block) => block.trimEnd()),
    ...localSynced.map((block) => block.trimEnd()),
  ].filter((part) => part.trim() !== '')
  return `${parts.join('\n\n')}\n`
}

/**
 * Linked (homebrewed) plugins from a remote profile manifest.
 * @param {any} profile - parsed profile package.json.
 * @returns {Array<{ name: string, path: string }>}
 */
export function remoteLinkPlugins(profile) {
  const dependencies = profile && typeof profile === 'object' ? profile.dependencies : null
  if (dependencies === null || typeof dependencies !== 'object') return []
  const plugins = []
  for (const [name, spec] of Object.entries(dependencies)) {
    if (typeof spec !== 'string') continue
    if (!spec.startsWith('link:') && !spec.startsWith('file:')) continue
    const path = spec.slice(spec.indexOf(':') + 1)
    if (typeof path === 'string' && path !== '') plugins.push({ name, path })
  }
  return plugins
}

/**
 * Parse the remote repo-fact lines printed by the pull script.
 * @param {string} text - TSV lines `REPO path repo head dirty` or `NONGIT path`.
 */
export function parseRepoFacts(text) {
  const facts = new Map()
  for (const rawLine of String(text ?? '').split('\n')) {
    const line = rawLine.trim()
    if (line === '') continue
    const parts = line.split('\t')
    if (parts[0] === 'REPO' && parts.length >= 5) {
      facts.set(parts[1], {
        path: parts[1],
        repo: parts[2],
        head: parts[3],
        dirty: parts[4] !== '0',
      })
    } else if (parts[0] === 'NONGIT' && parts.length >= 2) {
      facts.set(parts[1], null)
    }
  }
  return facts
}

/**
 * Decide what pulling one host means for the local checkouts.
 * @param {{ remotePlugins: Array<{ name: string, path: string, repo: string, head: string, dirty: boolean }>, localPlugins: Array<{ name: string, kind: string, repo: string | null, commit: string | null, dirty: boolean, path: string }> }} input
 */
export function planPullActions({ remotePlugins, localPlugins }) {
  const byRepo = new Map()
  for (const plugin of localPlugins) {
    if (plugin.kind === 'git' && typeof plugin.repo === 'string' && plugin.repo !== '') byRepo.set(plugin.repo, plugin)
  }
  return remotePlugins.map((remote) => {
    const local = remote.repo ? byRepo.get(remote.repo) ?? null : null
    if (local === null) return { name: remote.name, remote, local: null, action: 'clone' }
    if (local.dirty === true) return { name: remote.name, remote, local, action: 'conflict', reason: 'local checkout has uncommitted changes' }
    if (local.commit === remote.head) return { name: remote.name, remote, local, action: 'unchanged' }
    return { name: remote.name, remote, local, action: 'update' }
  })
}

/** The Harness home directory for an environment. */
function harnessHome(environment = process.env) {
  return typeof environment.DSH_HOME === 'string' && environment.DSH_HOME !== ''
    ? environment.DSH_HOME
    : join(homedir(), '.dsh')
}

/**
 * Parse one-line JSON launch records published by running Web Hosts.
 * @param {string} text - concatenated run records.
 */
export function parseRunRecords(text) {
  const records = []
  for (const rawLine of String(text ?? '').split('\n')) {
    const line = rawLine.trim()
    if (!line.startsWith('{')) continue
    try {
      const value = JSON.parse(line)
      if (value !== null && typeof value === 'object' && Number.isSafeInteger(value.pid) && value.pid > 0) {
        records.push(value)
      }
    } catch {
      // A partial or foreign line is ignored.
    }
  }
  return records
}

/**
 * Describe how this Web Host was launched, for the shell's SSH status bar.
 * @param {string | null} origin - the listener origin, when it is known.
 * @param {NodeJS.ProcessEnv} [environment] - environment to read.
 */
export function sessionSnapshot(origin, environment = process.env) {
  const env = environment
  const launchedThroughSsh = env.DSH_REMOTE_DASH === '1'
    || (typeof env.SSH_CONNECTION === 'string' && env.SSH_CONNECTION !== '')
    || (typeof env.SSH_TTY === 'string' && env.SSH_TTY !== '')
  const tmux = typeof env.TMUX === 'string' && env.TMUX !== ''
  const systemd = typeof env.INVOCATION_ID === 'string' && env.INVOCATION_ID !== ''
  const persistent = tmux || systemd || process.ppid === 1 || env.DSH_REMOTE_DASH_PERSISTENT === '1'
  const profile = typeof env.DSH_PROFILE === 'string' && env.DSH_PROFILE !== '' ? env.DSH_PROFILE : 'web'
  let port = ''
  try {
    port = origin === null || origin === undefined ? '' : new URL(origin).port
  } catch {
    port = ''
  }
  const command = `tmux new -d -s dsh-web 'dsh --profile ${profile} --no-open${port === '' ? '' : ` --port ${port}`}'`
  return {
    launchedThroughSsh,
    persistent,
    tmux,
    systemd,
    pid: process.pid,
    ppid: process.ppid,
    port,
    origin: origin ?? null,
    hostname: hostname(),
    startedAt: Date.now() - Math.round(process.uptime() * 1000),
    profile,
    detachCommand: command,
  }
}

/**
 * Build the engine over injectable process primitives, so tests can run it
 * without a Cordis Context.
 * @param {{
 *   spawn?: typeof nodeSpawn,
 *   env?: NodeJS.ProcessEnv,
 *   home?: string,
 *   log?: (message: string) => void,
 * }} [options] - overrides for tests.
 */
export function createEngine(options = {}) {
  const spawnProcess = options.spawn ?? nodeSpawn
  const environment = options.env ?? process.env
  const home = options.home ?? homedir()
  const log = options.log ?? (() => {})

  /** Latest probe result by host, so the list can render without SSH. */
  const reports = new Map()
  /** Live and failed sessions by SSH destination. */
  const sessions = new Map()
  /** Tunnels to sessions this plugin attached to, keyed host:pid. */
  const attachedSessions = new Map()
  /** Connections being established, so one click cannot start two. */
  const pending = new Map()
  let disposed = false

  /** The JSON file holding page-added hosts. */
  function savedHostsPath() {
    const dshHome = typeof environment.DSH_HOME === 'string' && environment.DSH_HOME !== ''
      ? environment.DSH_HOME
      : join(home, '.dsh')
    return join(dshHome, 'remote-dsh', 'hosts.json')
  }

  /**
   * Read the page-owned state, tolerating a missing or broken file. The file is
   * re-read on every access because another running GUI for the same profile
   * may share it.
   */
  async function readSavedState() {
    try {
      const parsed = JSON.parse(await readFile(savedHostsPath(), 'utf8'))
      return {
        hosts: Array.isArray(parsed?.hosts) ? parsed.hosts.filter((host) => isSafeHost(host)) : [],
        favorites: Array.isArray(parsed?.favorites) ? parsed.favorites.filter((host) => isSafeHost(host)) : [],
      }
    } catch {
      return { hosts: [], favorites: [] }
    }
  }

  /**
   * Persist the page-owned state.
   * @param {{ hosts: string[], favorites: string[] }} state - the full state.
   */
  async function writeSavedState(state) {
    const path = savedHostsPath()
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `${JSON.stringify({ hosts: state.hosts, favorites: state.favorites }, null, 2)}\n`, 'utf8')
  }

  /**
   * Read the git facts of one plugin source directory.
   * @param {string} path - plugin directory.
   * @returns {Promise<{ repo: string | null, commit: string | null, branch: string | null, dirty: boolean }>}
   */
  async function gitFacts(path) {
    const run = async (args) => {
      const result = await runCommand('git', args, { timeoutMs: 10_000 })
      return result.code === 0 ? result.stdout.trim() : ''
    }
    if (!existsSync(join(path, '.git'))) {
      return { repo: null, commit: null, branch: null, dirty: false }
    }
    const repo = await run(['-C', path, 'remote', 'get-url', 'origin'])
    const commit = await run(['-C', path, 'rev-parse', 'HEAD'])
    const branch = await run(['-C', path, 'rev-parse', '--abbrev-ref', 'HEAD'])
    const status = await run(['-C', path, 'status', '--porcelain'])
    return {
      repo: repo === '' ? null : repo,
      commit: commit === '' ? null : commit,
      branch: branch === '' ? null : branch,
      dirty: status !== '',
    }
  }

  /** The profile directory this process runs from. */
  function profileDirectory() {
    const explicit = environment.DSH_PROFILE_DIR
    if (typeof explicit === 'string' && explicit !== '') return explicit
    const dshHome = typeof environment.DSH_HOME === 'string' && environment.DSH_HOME !== ''
      ? environment.DSH_HOME
      : join(home, '.dsh')
    const profile = typeof environment.DSH_PROFILE === 'string' && environment.DSH_PROFILE !== ''
      ? environment.DSH_PROFILE
      : 'web'
    return join(dshHome, 'profiles', profile)
  }

  /** Where a pulled plugin checkout goes when the caller does not choose. */
  function defaultPullDirectory() {
    const explicit = environment.DSH_PULL_DIR
    if (typeof explicit === 'string' && explicit !== '') return explicit
    const funProjects = join(home, 'Documents_shared', 'Projects', 'Fun_projects')
    if (existsSync(funProjects)) return join(funProjects, 'Deepseek_harness', 'Pulled')
    return join(dirname(savedHostsPath()), 'pulled')
  }

  /** Where an exported sync bundle goes when the caller does not choose. */
  function defaultSyncDirectory() {
    const explicit = environment.DSH_SYNC_DIR
    if (typeof explicit === 'string' && explicit !== '') return explicit
    const funProjects = join(home, 'Documents_shared', 'Projects', 'Fun_projects')
    if (existsSync(funProjects)) return join(funProjects, 'Deepseek_harness', 'Plugins')
    return join(dirname(savedHostsPath()), 'sync')
  }

  /**
   * Inventory of this profile: homebrewed (linked) plugins with their source
   * directories, registry plugins with their versions, and the settings patch.
   */
  async function syncInventory() {
    const profileDir = profileDirectory()
    let manifest = {}
    try {
      manifest = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8'))
    } catch {
      // A missing profile manifest still yields a usable empty inventory.
    }
    const dependencies = manifest?.dependencies ?? {}
    const bundles = Array.isArray(manifest?.dsh?.profile?.bundles) ? manifest.dsh.profile.bundles : []
    const patchPath = join(profileDir, 'cordis.patch.yml')
    let patchText = ''
    try {
      patchText = await readFile(patchPath, 'utf8')
    } catch {
      patchText = ''
    }
    const configuredNames = patchNames(patchText)
    const homebrewed = []
    const web = []
    for (const [name, spec] of Object.entries(dependencies)) {
      if (typeof spec !== 'string') continue
      if (spec.startsWith('link:') || spec.startsWith('file:')) {
        const path = spec.slice(spec.indexOf(':') + 1)
        const exists = existsSync(path)
        const git = exists ? await gitFacts(path) : { repo: null, commit: null, branch: null, dirty: false }
        homebrewed.push({
          name,
          path,
          exists,
          hasOptions: configuredNames.has(name),
          kind: git.repo === null ? 'local' : 'git',
          repo: git.repo,
          commit: git.commit,
          branch: git.branch,
          dirty: git.dirty,
        })
        continue
      }
      let version = spec
      try {
        const installed = JSON.parse(await readFile(join(profileDir, 'node_modules', name, 'package.json'), 'utf8'))
        if (typeof installed.version === 'string') version = installed.version
      } catch {
        // Fall back to the declared spec.
      }
      web.push({ name, version, hasOptions: configuredNames.has(name) })
    }
    const patchBytes = patchText.length
    return {
      profileDir,
      defaultDir: defaultSyncDirectory(),
      bundles,
      homebrewed,
      web,
      settings: { patchPath, patchBytes },
    }
  }

  /**
   * Copy the chosen homebrewed plugins and optionally the profile patch into a
   * transferable folder, with a manifest describing the chosen registry plugins.
   * @param {string} [rawDir] - destination folder; defaults to the sync folder.
   * @param {{ plugins?: string[], registry?: string[], settings?: boolean }} [selection]
   */
  async function exportSyncBundle(rawDir, selection = {}) {
    const inventory = await syncInventory()
    const choose = (entries, requested) => {
      if (!Array.isArray(requested)) return entries
      const wanted = new Set(requested.filter((name) => typeof name === 'string'))
      return entries.filter((entry) => wanted.has(entry.name))
    }
    const homebrewed = choose(inventory.homebrewed, selection.plugins)
    const web = choose(inventory.web, selection.registry)
    const includeSettings = selection.settings !== false
    const withoutOptions = Array.isArray(selection.withoutOptions)
      ? selection.withoutOptions.filter((name) => typeof name === 'string')
      : []
    if (homebrewed.length === 0 && web.length === 0 && includeSettings === false) {
      throw new Error('Select at least one plugin or the settings patch to export.')
    }
    const requested = typeof rawDir === 'string' ? rawDir.trim() : ''
    const target = resolve(requested === '' ? inventory.defaultDir : requested)
    if (target === dirname(target)) throw new Error('Choose a folder, not the filesystem root.')
    if (target === resolve(home)) throw new Error('Choose a subfolder, not the home directory itself.')
    const settingsRoot = join(target, 'settings')
    await mkdir(settingsRoot, { recursive: true })
    const copiedSettings = []
    if (includeSettings && inventory.settings.patchBytes > 0) {
      const destination = join(settingsRoot, 'cordis.patch.yml')
      if (withoutOptions.length === 0) {
        await cp(inventory.settings.patchPath, destination)
      } else {
        const localPatch = await readFile(inventory.settings.patchPath, 'utf8')
        await writeFile(destination, filterPatch(localPatch, withoutOptions), 'utf8')
      }
      copiedSettings.push({ from: inventory.settings.patchPath, to: destination })
    }
    const local = await localVersion()
    const manifest = {
      generatedAt: new Date().toISOString(),
      dshVersion: local.version,
      profile: inventory.profileDir,
      bundles: inventory.bundles,
      homebrewed,
      web,
      settings: copiedSettings,
      selected: {
        homebrewed: homebrewed.map((plugin) => plugin.name),
        registry: web.map((plugin) => plugin.name),
        settings: includeSettings,
        withoutOptions,
      },
    }
    await writeFile(join(target, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    await writeFile(join(target, 'README.md'), syncReadme(manifest), 'utf8')
    return { dir: target, plugins: homebrewed, registry: web, settings: copiedSettings }
  }

  /**
   * Human-readable companion for an exported bundle.
   * @param {{ dshVersion: string | null, profile: string, homebrewed: Array<{name: string}>, web: Array<{name: string, version: string}>, missing: Array<{name: string, path: string}> }} manifest
   */
  function syncReadme(manifest) {
    const pluginLines = manifest.homebrewed.map((plugin) => {
      if (plugin.kind !== 'git') {
        return `- \`${plugin.name}\` — not under version control (push it to GitHub before syncing)`
      }
      const dirty = plugin.dirty === true ? ' — has uncommitted changes' : ''
      return `- \`${plugin.name}\` — ${plugin.repo} @ ${plugin.commit} (${plugin.branch})${dirty}`
    })
    const lines = [
      '# DSH sync bundle',
      '',
      `Exported ${new Date().toISOString()} from DSH ${manifest.dshVersion ?? 'unknown'} (${manifest.profile}).`,
      '',
      'This bundle references plugins by repository and commit; it does not copy their sources.',
      '',
      '## Homebrewed plugins (cloned on the target)',
      '',
      ...(pluginLines.length === 0 ? ['- none selected'] : pluginLines),
      '',
      '## Registry plugins (recorded only)',
      '',
      ...(manifest.web.length === 0 ? ['- none selected'] : manifest.web.map((plugin) => `- \`${plugin.name}@${plugin.version}\``)),
      '',
      '## Settings',
      '',
      ...(manifest.settings.length === 0 ? ['Not included in this export.'] : ['`settings/cordis.patch.yml` is the profile patch layer. It holds plugin configuration and UI preferences; it does not hold credentials.']),
      '',
      '## Not exported',
      '',
      '`~/.dsh/.credentials.yaml`, `.env` files, session logs, and session storage stay on this machine.',
      '',
    ]
    return `${lines.join('\n')}\n`
  }

  /**
   * Run one ssh command with a byte payload on stdin.
   * @param {string} host - SSH destination.
   * @param {string} command - remote command string.
   * @param {string | Buffer} input - bytes written to stdin.
   * @param {number} [timeoutMs] - budget.
   */
  function runSshInput(host, command, input, timeoutMs = 120_000) {
    return new Promise((resolve) => {
      let child
      try {
        child = spawnProcess('ssh', [...SSH_BASE, host, command], { stdio: ['pipe', 'pipe', 'pipe'] })
      } catch (error) {
        resolve({ code: -1, stdout: '', stderr: String(error?.message ?? error) })
        return
      }
      let stdout = ''
      let stderr = ''
      let settled = false
      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM')
        } catch {
          // Already gone.
        }
        finish({ code: -1, stdout, stderr: `${tail(stderr)} (timed out)` })
      }, timeoutMs)
      const finish = (result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      }
      child.stdout?.on('data', (chunk) => {
        stdout = tail(stdout + String(chunk), 64_000)
      })
      child.stderr?.on('data', (chunk) => {
        stderr = tail(stderr + String(chunk), 64_000)
      })
      child.on('error', (error) => {
        finish({ code: -1, stdout, stderr: `${tail(stderr)}${error.message}` })
      })
      child.on('close', (code) => {
        finish({ code, stdout, stderr })
      })
      child.stdin?.end(input)
    })
  }

  /** First and last part of a command error, so a CLI message is not reduced to a stack tail. */
  function errorDetail(text, limit = 900) {
    const value = String(text ?? '').trim()
    if (value.length <= limit) return value
    return `${value.slice(0, 500)} … ${value.slice(value.length - 350)}`
  }

  /**
   * The remote home directory, resolved once so commands never pass a literal
   * `$HOME` to a package manager.
   * @param {string} host - SSH destination.
   * @param {string} prefix - the working PATH prefix.
   */
  async function remoteHome(host, prefix) {
    const result = await runSsh(host, remoteCommand(prefix, 'printf "%s" "$HOME"'), { timeoutMs: 20_000 })
    const value = result.stdout.trim()
    if (result.code !== 0 || !value.startsWith('/')) {
      throw new Error(`Could not read the home directory on ${host}: ${errorDetail(result.stderr || result.stdout)}`)
    }
    return value
  }

  /** Whether a git failure looks like missing credentials rather than a real error. */
  function looksLikeAuthFailure(text) {
    return /Permission denied \(publickey\)|Could not read from remote repository|Authentication failed|Host key verification failed|Repository not found|terminal prompts disabled/i.test(text)
  }

  /**
   * The web profile directory on a host.
   * @param {string} host - SSH destination.
   * @param {string} prefix - the working PATH prefix.
   */
  async function remoteProfileDirectory(host, prefix) {
    const result = await runSsh(
      host,
      remoteCommand(prefix, 'printf "%s" "${DSH_HOME:-$HOME/.dsh}/profiles/web"'),
      { timeoutMs: 20_000 },
    )
    const value = result.stdout.trim()
    if (result.code !== 0 || !value.startsWith('/')) {
      throw new Error(`Could not locate the Web profile on ${host}: ${tail(result.stderr || result.stdout, 400)}`)
    }
    return value
  }

  /**
   * Append plugin names to a host profile's bundle list, preserving order.
   * @param {string} host - SSH destination.
   * @param {string} prefix - the working PATH prefix.
   * @param {string} profileDir - absolute remote profile directory.
   * @param {string[]} names - bundle names to add.
   */
  async function addRemoteBundles(host, prefix, profileDir, names) {
    if (names.length === 0) return
    const program = [
      'use strict;',
      'use warnings;',
      'use JSON::PP;',
      'my $file = shift @ARGV;',
      'open my $in, "<", $file or die "open: $!";',
      'local $/; my $raw = <$in>; close $in;',
      'my $data = JSON::PP->new->decode($raw);',
      '$data->{dsh}{profile}{bundles} ||= [];',
      'my %have = map { $_ => 1 } @{ $data->{dsh}{profile}{bundles} };',
      'for my $name (@ARGV) { push @{ $data->{dsh}{profile}{bundles} }, $name unless $have{$name}; }',
      'open my $out, ">", "$file.tmp" or die "write: $!";',
      'print $out JSON::PP->new->pretty->canonical->encode($data);',
      'close $out;',
      'rename "$file.tmp", $file or die "rename: $!";',
    ].join(' ')
    const command = `perl -e ${shellQuote(program)} ${shellQuote(join(profileDir, 'package.json'))} ${names.map((name) => shellQuote(name)).join(' ')}`
    const result = await runSsh(host, remoteCommand(prefix, command), { timeoutMs: 30_000 })
    if (result.code !== 0) {
      throw new Error(`Could not update the bundle list on ${host}: ${tail(result.stderr || result.stdout, 500)}`)
    }
  }

  /**
   * Read what is already installed on a host, with as few round trips as the
   * parallel-safe sequential form allows: the profile manifest, each target's
   * git head, and the settings patch checksum. Any failure leaves that part
   * unknown so the caller falls back to installing it.
   * @param {string} host - SSH destination.
   * @param {string} prefix - the working PATH prefix.
   * @param {string} profileDir - absolute remote profile directory.
   * @param {string[]} targets - absolute repository directories.
   */
  async function syncPreflight(host, prefix, profileDir, targets) {
    const state = { profile: null, heads: new Map(), settingsHash: null }
    const profileResult = await runSsh(host, remoteCommand(prefix, `cat ${shellQuote(join(profileDir, 'package.json'))}`), { timeoutMs: 30_000 })
    if (profileResult.code === 0) {
      try {
        state.profile = JSON.parse(profileResult.stdout)
      } catch {
        state.profile = null
      }
    }
    if (targets.length > 0) {
      const script = `for t in ${targets.map((target) => shellQuote(target)).join(' ')}; do if [ -d "$t/.git" ]; then printf '%s\\t%s\\t%s\\n' "$(git -C "$t" rev-parse HEAD 2>/dev/null)" "$(git -C "$t" status --porcelain 2>/dev/null | wc -l | tr -d ' ')" "$t"; else printf 'MISSING\\t%s\\n' "$t"; fi; done`
      const headsResult = await runSsh(host, remoteCommand(prefix, script), { timeoutMs: 60_000 })
      for (const rawLine of String(headsResult.stdout ?? '').split('\n')) {
        const line = rawLine.trim()
        if (line === '') continue
        const parts = line.split('\t')
        if (parts[0] === 'MISSING' && parts.length >= 2) {
          state.heads.set(parts[1], 'MISSING')
          continue
        }
        if (/^[0-9a-f]{7,40}$/u.test(parts[0] ?? '') && parts.length >= 3) {
          state.heads.set(parts[2], { head: parts[0], dirty: parts[1] !== '0' })
        }
      }
    }
    const patchResult = await runSsh(host, remoteCommand(prefix, `cat ${shellQuote(join(profileDir, 'cordis.patch.yml'))} 2>/dev/null`), { timeoutMs: 30_000 })
    if (patchResult.code === 0) {
      state.settingsText = patchResult.stdout
      state.settingsHash = patchResult.stdout.trim() === ''
        ? null
        : createHash('sha256').update(patchResult.stdout).digest('hex')
    }
    return state
  }

  /** Whether two git revisions name the same commit, allowing an abbreviation. */
  function sameCommit(left, right) {
    if (typeof left !== 'string' || typeof right !== 'string' || left === '' || right === '') return false
    return left === right || left.startsWith(right) || right.startsWith(left)
  }

  /**
   * Install an exported bundle on a host. Git plugins are cloned or fast-reset
   * to the exported commit, then installed into that host's Web profile; the
   * settings patch is applied only when it was exported and selected.
   * @param {string} rawHost - SSH destination.
   * @param {{ dir?: string, plugins?: string[], registry?: string[], settings?: boolean }} [options]
   */
  async function syncInstall(rawHost, options = {}) {
    const host = requireHost(rawHost)
    const dir = typeof options.dir === 'string' && options.dir.trim() !== ''
      ? resolve(options.dir.trim())
      : defaultSyncDirectory()
    let manifest
    try {
      manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
    } catch {
      throw new Error(`No exported bundle at ${dir}. Export the bundle before installing it.`)
    }
    const chosen = (entries, names) => (Array.isArray(names)
      ? entries.filter((entry) => names.includes(entry.name))
      : entries)
    const gitPlugins = chosen(Array.isArray(manifest.homebrewed) ? manifest.homebrewed : [], options.plugins)
    const registryPlugins = chosen(Array.isArray(manifest.web) ? manifest.web : [], options.registry)
    const includeSettings = options.settings !== false && manifest.selected?.settings !== false
    if (gitPlugins.length === 0 && registryPlugins.length === 0 && includeSettings === false) {
      throw new Error('The exported bundle has nothing selected to install.')
    }

    const probed = await probeDsh(host)
    if (probed.sshError !== undefined) throw new Error(`SSH to ${host} failed: ${probed.sshError}`)
    if (probed.version === null) {
      throw new Error(`DeepSeek Harness is not installed on ${host}. Install it on that machine before syncing.`)
    }
    const prefix = probed.prefix ?? 'bash -lc'
    const gitCheck = await runSsh(host, remoteCommand(prefix, 'git --version'), { timeoutMs: 20_000 })
    if (gitCheck.code !== 0) {
      throw new Error(`git is not available on ${host}. Install git there before syncing plugins.`)
    }
    const profileDir = await remoteProfileDirectory(host, prefix)
    const homeDir = await remoteHome(host, prefix)
    const reposRoot = `${homeDir}/.dsh/remote-dsh/repos`
    const targets = gitPlugins
      .filter((plugin) => plugin.kind === 'git' && typeof plugin.repo === 'string' && plugin.repo !== '')
      .map((plugin) => `${reposRoot}/${String(plugin.name).replace(/^@/, '').replace(/[^A-Za-z0-9._-]+/g, '__')}`)
    let preflight = null
    try {
      preflight = await syncPreflight(host, prefix, profileDir, targets)
    } catch {
      preflight = null
    }
    const remoteDeps = preflight?.profile?.dependencies && typeof preflight.profile.dependencies === 'object'
      ? preflight.profile.dependencies
      : null
    const remoteBundles = Array.isArray(preflight?.profile?.dsh?.profile?.bundles)
      ? preflight.profile.dsh.profile.bundles
      : []
    const settingsSource = join(dir, 'settings', 'cordis.patch.yml')
    const withoutOptions = Array.isArray(options.withoutOptions)
      ? options.withoutOptions.filter((name) => typeof name === 'string')
      : (Array.isArray(manifest.selected?.withoutOptions) ? manifest.selected.withoutOptions : [])
    let mergedSettings = null
    if (includeSettings) {
      try {
        const localPatch = await readFile(settingsSource, 'utf8')
        const syncedNames = [...patchNames(localPatch)].filter((name) => !withoutOptions.includes(name))
        mergedSettings = mergePatches(localPatch, preflight?.settingsText ?? '', syncedNames)
      } catch {
        mergedSettings = null
      }
    }
    const mergedSettingsHash = mergedSettings === null
      ? null
      : createHash('sha256').update(mergedSettings).digest('hex')

    const installed = []
    let changed = false
    const bundleNames = []
    for (const plugin of gitPlugins) {
      if (plugin.kind !== 'git' || typeof plugin.repo !== 'string' || plugin.repo === '') {
        installed.push({ name: plugin.name, kind: 'local', ok: false, error: 'Not under version control; push it to GitHub first.' })
        continue
      }
      if (typeof plugin.commit !== 'string' || !/^[0-9a-f]{7,40}$/.test(plugin.commit)) {
        installed.push({ name: plugin.name, kind: 'git', ok: false, error: 'The exported commit is not a valid git revision.' })
        continue
      }
      const slug = String(plugin.name).replace(/^@/, '').replace(/[^A-Za-z0-9._-]+/g, '__')
      const target = `${reposRoot}/${slug}`
      const linkValue = `link:${target}`
      const alreadyInstalled = remoteDeps !== null && remoteDeps[plugin.name] === linkValue
      const bundleListed = remoteBundles.includes(plugin.name)
      const remoteState = preflight?.heads?.get(target)
      const remoteHead = remoteState !== null && typeof remoteState === 'object' ? remoteState.head : remoteState
      const remoteDirty = remoteState !== null && typeof remoteState === 'object' && remoteState.dirty === true
      if (remoteDirty && !sameCommit(remoteHead, plugin.commit)) {
        installed.push({
          name: plugin.name,
          kind: 'git',
          ok: false,
          status: 'conflict',
          error: `the checkout on ${host} has uncommitted changes at ${target}`,
        })
        continue
      }
      if (sameCommit(remoteHead, plugin.commit) && alreadyInstalled && bundleListed) {
        installed.push({
          name: plugin.name,
          kind: 'git',
          ok: true,
          unchanged: true,
          from: remoteHead ?? null,
          to: plugin.commit,
          commit: plugin.commit,
        })
        continue
      }
      const script = [
        `mkdir -p ${shellQuote(reposRoot)}`,
        `if [ -d ${shellQuote(`${target}/.git`)} ]; then git -C ${shellQuote(target)} fetch --quiet origin && git -C ${shellQuote(target)} reset --hard --quiet ${plugin.commit}; else git clone --quiet ${shellQuote(plugin.repo)} ${shellQuote(target)} && git -C ${shellQuote(target)} reset --hard --quiet ${plugin.commit}; fi`,
      ].join(' && ')
      const cloned = await runSsh(host, remoteCommand(prefix, script), { timeoutMs: 300_000 })
      if (cloned.code !== 0) {
        const detail = errorDetail((cloned.stderr || cloned.stdout).trim())
        installed.push({
          name: plugin.name,
          kind: 'git',
          ok: false,
          ...(looksLikeAuthFailure(detail) ? { authFailed: true } : {}),
          error: detail,
        })
        continue
      }
      changed = true
      if (!alreadyInstalled) {
        const added = await runSsh(
          host,
          remoteCommand(prefix, `dsh plugin --profile web add ${shellQuote(target)}`),
          { timeoutMs: 300_000 },
        )
        if (added.code !== 0) {
          installed.push({
            name: plugin.name,
            kind: 'git',
            ok: false,
            ...(looksLikeAuthFailure(added.stderr) ? { authFailed: true } : {}),
            error: errorDetail((added.stderr || added.stdout).trim()),
          })
          continue
        }
      }
      installed.push({
        name: plugin.name,
        kind: 'git',
        ok: true,
        from: remoteHead ?? null,
        to: plugin.commit,
        repo: plugin.repo,
        commit: plugin.commit,
      })
      if (!bundleListed) bundleNames.push(plugin.name)
    }

    for (const plugin of registryPlugins) {
      const version = typeof plugin.version === 'string' && /^[A-Za-z0-9.+-]+$/.test(plugin.version) ? plugin.version : null
      const spec = version === null ? String(plugin.name) : `${plugin.name}@${version}`
      const installedVersion = remoteDeps !== null && typeof remoteDeps[plugin.name] === 'string' ? remoteDeps[plugin.name] : null
      if (installedVersion !== null && version !== null && (installedVersion === version || installedVersion.startsWith(version))) {
        installed.push({ name: plugin.name, kind: 'registry', ok: true, unchanged: true, version })
        continue
      }
      changed = true
      if (!/^@?[A-Za-z0-9._/-]+(@[A-Za-z0-9.+-]+)?$/.test(spec)) {
        installed.push({ name: plugin.name, kind: 'registry', ok: false, error: 'The recorded version is not installable from a registry.' })
        continue
      }
      const added = await runSsh(host, remoteCommand(prefix, `dsh plugin --profile web add ${shellQuote(spec)}`), {
        timeoutMs: 600_000,
      })
      if (added.code !== 0) {
        installed.push({
          name: plugin.name,
          kind: 'registry',
          ok: false,
          error: errorDetail((added.stderr || added.stdout).trim()),
        })
        continue
      }
      installed.push({ name: plugin.name, kind: 'registry', ok: true, version: version ?? 'latest' })
      bundleNames.push(plugin.name)
    }

    const failures = installed.filter((entry) => entry.ok !== true && entry.kind !== 'local')
    if (failures.some((entry) => entry.authFailed === true)) {
      const repos = failures.filter((entry) => entry.authFailed === true).map((entry) => entry.name).join(', ')
      installed.push({
        name: 'github-auth',
        kind: 'auth',
        ok: false,
        authFailed: true,
        error: `GitHub key is not present on ${host} or is not authorised for ${repos}. Add a deploy key (or register that machine key with GitHub) and retry.`,
      })
    }

    let settingsApplied = false
    if (includeSettings && mergedSettingsHash !== null && preflight?.settingsHash === mergedSettingsHash) {
      installed.push({ name: 'settings', kind: 'settings', ok: true, unchanged: true })
    } else if (includeSettings) {
      const content = mergedSettings === null ? null : Buffer.from(mergedSettings, 'utf8')
      if (content === null) {
        installed.push({ name: 'settings', kind: 'settings', ok: false, error: 'The bundle has no settings/cordis.patch.yml.' })
      } else {
        const inbox = `${homeDir}/.dsh/remote-dsh/sync-inbox/cordis.patch.yml`
        const uploaded = await runSshInput(
          host,
          remoteCommand(prefix, `mkdir -p ${shellQuote(`${homeDir}/.dsh/remote-dsh/sync-inbox`)} && cat > ${shellQuote(inbox)}`),
          content,
        )
        if (uploaded.code !== 0) {
          installed.push({ name: 'settings', kind: 'settings', ok: false, error: errorDetail((uploaded.stderr || uploaded.stdout).trim()) })
        } else {
          const patchPath = join(profileDir, 'cordis.patch.yml')
          const applied = await runSsh(
            host,
            remoteCommand(prefix, [
              `if [ -f ${shellQuote(patchPath)} ]; then cp ${shellQuote(patchPath)} ${shellQuote(`${patchPath}.bak`)}; fi`,
              `cp ${shellQuote(inbox)} ${shellQuote(patchPath)}`,
            ].join(' && ')),
            { timeoutMs: 30_000 },
          )
          if (applied.code !== 0) {
            installed.push({ name: 'settings', kind: 'settings', ok: false, error: errorDetail((applied.stderr || applied.stdout).trim()) })
          } else {
            settingsApplied = true
            changed = true
            installed.push({ name: 'settings', kind: 'settings', ok: true })
          }
        }
      }
    }

    let bundlesUpdated = []
    const okNames = bundleNames.filter(Boolean)
    if (okNames.length > 0) {
      await addRemoteBundles(host, prefix, profileDir, okNames)
      bundlesUpdated = okNames
    }

    const local = await localVersion()
    return {
      host,
      dir,
      profileDir,
      localVersion: local.version,
      remoteVersion: probed.version,
      installed,
      settingsApplied,
      bundlesUpdated,
      restartRequired: changed,
    }
  }

  /**
   * Pull the other machine's plugins into this profile: linked plugins are
   * matched to local checkouts by repository URL, fast-forwarded to the remote
   * commit, and cloned into the pull folder when they are not here yet. An
   * optional settings pull merges the remote patch, keeping this machine's
   * entries for plugins whose options are not synced.
   * @param {string} rawHost - SSH destination.
   * @param {{ settings?: boolean, withoutOptions?: string[], pullDir?: string }} [options]
   */
  async function syncPull(rawHost, options = {}) {
    const host = requireHost(rawHost)
    const probed = await probeDsh(host)
    if (probed.sshError !== undefined) throw new Error(`SSH to ${host} failed: ${probed.sshError}`)
    if (probed.version === null) {
      throw new Error(`DeepSeek Harness is not installed on ${host}. Install it on that machine before pulling.`)
    }
    const prefix = probed.prefix ?? 'bash -lc'
    const profileDir = await remoteProfileDirectory(host, prefix)
    const homeDir = await remoteHome(host, prefix)
    const profileResult = await runSsh(host, remoteCommand(prefix, `cat ${shellQuote(join(profileDir, 'package.json'))}`), { timeoutMs: 30_000 })
    let profile = null
    try {
      profile = JSON.parse(profileResult.stdout)
    } catch {
      profile = null
    }
    if (profile === null) throw new Error(`Could not read the profile on ${host}.`)
    const patchResult = await runSsh(host, remoteCommand(prefix, `cat ${shellQuote(join(profileDir, 'cordis.patch.yml'))} 2>/dev/null`), { timeoutMs: 30_000 })
    const remotePatch = patchResult.stdout ?? ''
    const linked = remoteLinkPlugins(profile)
    const resolveRemotePath = (path) => {
      if (path.startsWith('/')) return path
      if (path.startsWith('~/')) return `${homeDir}/${path.slice(2)}`
      return `${profileDir}/${path}`
    }
    const facts = new Map()
    const safePaths = linked.map((plugin) => resolveRemotePath(plugin.path)).filter((path) => !/[\t\n]/u.test(path))
    if (safePaths.length > 0) {
      const script = `for p in ${safePaths.map((path) => shellQuote(path)).join(' ')}; do if [ -d "$p/.git" ]; then printf 'REPO\t%s\t%s\t%s\t%s\n' "$p" "$(git -C "$p" remote get-url origin 2>/dev/null)" "$(git -C "$p" rev-parse HEAD 2>/dev/null)" "$(git -C "$p" status --porcelain 2>/dev/null | wc -l | tr -d ' ')"; else printf 'NONGIT\t%s\n' "$p"; fi; done`
      const result = await runSsh(host, remoteCommand(prefix, script), { timeoutMs: 120_000 })
      for (const [key, value] of parseRepoFacts(result.stdout)) facts.set(key, value)
    }
    const remotePlugins = linked.map((plugin) => {
      const path = resolveRemotePath(plugin.path)
      const fact = facts.get(path)
      return {
        name: plugin.name,
        path,
        repo: fact === null || fact === undefined ? '' : fact.repo,
        head: fact === null || fact === undefined ? '' : fact.head,
        dirty: fact === null || fact === undefined ? false : fact.dirty,
      }
    })
    const localInventory = await syncInventory()
    const plan = planPullActions({ remotePlugins, localPlugins: localInventory.homebrewed })
    const pullRoot = typeof options.pullDir === 'string' && options.pullDir.trim() !== ''
      ? resolve(options.pullDir.trim())
      : defaultPullDirectory()
    const results = []
    let changed = false
    const slug = (name) => String(name).replace(/^@/, '').replace(/[^A-Za-z0-9._-]+/g, '__')
    for (const entry of plan) {
      if (entry.action === 'unchanged') {
        results.push({ name: entry.name, ok: true, status: 'unchanged' })
        continue
      }
      if (entry.action === 'conflict') {
        results.push({ name: entry.name, ok: false, status: 'conflict', error: entry.reason })
        continue
      }
      if (entry.action === 'update') {
        const has = async () => (await runCommand('git', ['-C', entry.local.path, 'cat-file', '-e', `${entry.remote.head}^{commit}`], { timeoutMs: 30_000 })).code === 0
        if (!(await has())) {
          await runCommand('git', ['-C', entry.local.path, 'fetch', '--quiet', 'origin'], { timeoutMs: 180_000 })
        }
        if (!(await has()) && entry.remote.path !== '' && !/\s/u.test(entry.remote.path)) {
          // The commit may exist only on that machine; fetch it straight over SSH.
          await runCommand('git', ['-C', entry.local.path, 'fetch', '--quiet', `${host}:${entry.remote.path}`, 'HEAD'], { timeoutMs: 300_000 })
        }
        if (!(await has())) {
          results.push({ name: entry.name, ok: false, status: 'error', error: 'could not fetch the remote commit from that machine or its origin' })
          continue
        }
        const remoteIsAncestor = (await runCommand('git', ['-C', entry.local.path, 'merge-base', '--is-ancestor', entry.remote.head, entry.local.commit], { timeoutMs: 30_000 })).code === 0
        const localIsAncestor = (await runCommand('git', ['-C', entry.local.path, 'merge-base', '--is-ancestor', entry.local.commit, entry.remote.head], { timeoutMs: 30_000 })).code === 0
        if (remoteIsAncestor && !localIsAncestor) {
          results.push({ name: entry.name, ok: true, status: 'ahead', local: entry.local.commit, remote: entry.remote.head })
          continue
        }
        if (!localIsAncestor) {
          results.push({ name: entry.name, ok: false, status: 'conflict', error: 'the two histories have diverged' })
          continue
        }
        const merged = await runCommand('git', ['-C', entry.local.path, 'merge', '--ff-only', entry.remote.head], { timeoutMs: 180_000 })
        if (merged.code !== 0) {
          results.push({ name: entry.name, ok: false, status: 'conflict', error: 'the local branch cannot fast-forward to the remote commit' })
          continue
        }
        changed = true
        results.push({ name: entry.name, ok: true, status: 'updated', from: entry.local.commit, to: entry.remote.head })
        continue
      }
      const destination = join(pullRoot, slug(entry.name))
      if (existsSync(destination)) {
        const headResult = await runCommand('git', ['-C', destination, 'rev-parse', 'HEAD'], { timeoutMs: 30_000 })
        const dirtyResult = await runCommand('git', ['-C', destination, 'status', '--porcelain'], { timeoutMs: 30_000 })
        const clonedHead = headResult.code === 0 ? headResult.stdout.trim() : ''
        const clonedDirty = dirtyResult.code === 0 && dirtyResult.stdout.trim() !== ''
        if (clonedHead === entry.remote.head) {
          results.push({ name: entry.name, ok: true, status: 'unchanged', path: destination })
          continue
        }
        if (clonedDirty) {
          results.push({ name: entry.name, ok: false, status: 'conflict', error: `the clone at ${destination} has uncommitted changes` })
          continue
        }
        if (clonedHead !== '' && entry.remote.path !== '' && !/\s/u.test(entry.remote.path)) {
          await runCommand('git', ['-C', destination, 'fetch', '--quiet', `${host}:${entry.remote.path}`, 'HEAD'], { timeoutMs: 300_000 })
          const merged = await runCommand('git', ['-C', destination, 'merge', '--ff-only', entry.remote.head], { timeoutMs: 180_000 })
          if (merged.code === 0) {
            changed = true
            results.push({ name: entry.name, ok: true, status: 'updated', from: clonedHead, to: entry.remote.head, path: destination })
            continue
          }
        }
        results.push({ name: entry.name, ok: false, status: 'conflict', error: `target already exists at ${destination}` })
        continue
      }
      const source = entry.remote.path !== '' && !/\s/u.test(entry.remote.path) ? `${host}:${entry.remote.path}` : entry.remote.repo
      if (source === '') {
        results.push({ name: entry.name, ok: false, status: 'conflict', error: 'that plugin is not in a git repository' })
        continue
      }
      await mkdir(pullRoot, { recursive: true })
      const cloned = await runCommand('git', ['clone', '--quiet', source, destination], { timeoutMs: 600_000, cwd: home })
      if (cloned.code !== 0) {
        results.push({ name: entry.name, ok: false, status: 'error', error: errorDetail(cloned.stderr) })
        continue
      }
      if (entry.remote.repo !== '') {
        await runCommand('git', ['-C', destination, 'remote', 'set-url', 'origin', entry.remote.repo], { timeoutMs: 30_000 })
      }
      changed = true
      results.push({ name: entry.name, ok: true, status: 'cloned', path: destination })
    }
    const remoteDeps = profile && typeof profile === 'object' && profile.dependencies && typeof profile.dependencies === 'object'
      ? profile.dependencies
      : {}
    const registry = localInventory.web
      .map((plugin) => {
        const spec = remoteDeps[plugin.name]
        return typeof spec === 'string'
          ? { name: plugin.name, local: plugin.version, remote: spec, differs: plugin.version !== spec }
          : null
      })
      .filter((entry) => entry !== null)
    let settingsApplied = false
    let settingsBackup = null
    if (options.settings === true && remotePatch.trim() !== '') {
      const localPatchPath = join(localInventory.profileDir, 'cordis.patch.yml')
      let localPatch = ''
      try {
        localPatch = await readFile(localPatchPath, 'utf8')
      } catch {
        localPatch = ''
      }
      const withoutOptions = Array.isArray(options.withoutOptions) ? options.withoutOptions : []
      const syncedNames = [...patchNames(remotePatch)].filter((name) => !withoutOptions.includes(name))
      const merged = mergePatches(remotePatch, localPatch, syncedNames)
      const mergedHash = createHash('sha256').update(merged).digest('hex')
      const localHash = localPatch === '' ? null : createHash('sha256').update(localPatch).digest('hex')
      if (mergedHash !== localHash) {
        if (localPatch !== '') {
          settingsBackup = `${localPatchPath}.bak-pull`
          await writeFile(settingsBackup, localPatch, 'utf8')
        }
        await writeFile(localPatchPath, merged, 'utf8')
        settingsApplied = true
        changed = true
      }
    }
    return { host, profileDir, pullRoot, results, registry, settingsApplied, settingsBackup, changed }
  }

  /** Directory holding this profile's launch records. */
  function runStateDirectory() {
    const dshHome = typeof environment.DSH_HOME === 'string' && environment.DSH_HOME !== ''
      ? environment.DSH_HOME
      : join(home, '.dsh')
    return join(dshHome, 'remote-dsh', 'run')
  }

  /**
   * Read every launch record on a host, keeping only live processes.
   * @param {string} rawHost - SSH destination.
   */
  async function remoteSessions(rawHost) {
    const host = requireHost(rawHost)
    const probed = await probeDsh(host)
    if (probed.sshError !== undefined) throw new Error(`SSH to ${host} failed: ${probed.sshError}`)
    const prefix = probed.prefix ?? 'bash -lc'
    const script = 'd="$HOME/.dsh/remote-dsh/run"; if [ -d "$d" ]; then for f in "$d"/*.json; do if [ -f "$f" ]; then cat "$f" && printf "\\n"; fi; done; fi'
    const result = await runSsh(host, remoteCommand(prefix, script), { timeoutMs: 30_000 })
    const records = parseRunRecords(result.stdout)
    const pids = records.map((record) => record.pid)
    const alive = new Set()
    if (pids.length > 0) {
      const check = await runSsh(host, remoteCommand(prefix, `for pid in ${pids.join(' ')}; do if kill -0 "$pid" 2>/dev/null; then echo "ALIVE $pid"; fi; done`), { timeoutMs: 30_000 })
      for (const rawLine of String(check.stdout ?? '').split('\n')) {
        const match = /^ALIVE (\d+)$/u.exec(rawLine.trim())
        if (match !== null) alive.add(Number(match[1]))
      }
    }
    return records
      .filter((record) => alive.has(record.pid))
      .map((record) => ({
        pid: record.pid,
        port: Number(record.port) || null,
        url: typeof record.url === 'string' ? record.url : '',
        startedAt: Number(record.startedAt) || null,
        ssh: record.launchedThroughSsh === true,
        persistent: record.persistent === true,
        hostname: typeof record.hostname === 'string' ? record.hostname : '',
        profile: typeof record.profile === 'string' ? record.profile : '',
      }))
  }

  /**
   * List a host's live sessions without their launch tokens.
   * @param {string} host - SSH destination.
   */
  async function listRemoteSessions(rawHost) {
    const host = requireHost(rawHost)
    const probed = await probeDsh(host)
    const sessions = await remoteSessions(host)
    const processResult = await runSsh(
      host,
      remoteCommand(probed.prefix ?? 'bash -lc', `pgrep -f "${DSH_PROCESS_PATTERN}" 2>/dev/null || true`),
      { timeoutMs: 30_000 },
    )
    const processes = String(processResult.stdout ?? '')
      .split('\n')
      .map((line) => Number(line.trim()))
      .filter((pid) => Number.isSafeInteger(pid) && pid > 0)
    return {
      host,
      processes,
      sessions: sessions.map((session) => ({
        pid: session.pid,
        port: session.port,
        startedAt: session.startedAt,
        ssh: session.ssh,
        persistent: session.persistent,
        hostname: session.hostname,
      })),
      attached: [...attachedSessions.values()]
        .filter((session) => session.host === host)
        .map((session) => ({ host, pid: session.attachedPid, url: session.url, localPort: session.localPort })),
    }
  }

  /**
   * Tunnel to an already-running session on a host.
   * @param {string} rawHost - SSH destination.
   * @param {number} pid - the target process id.
   */
  async function attachRemoteSession(rawHost, pid) {
    const host = requireHost(rawHost)
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Choose a running session to attach to.')
    const sessions = await remoteSessions(host)
    const target = sessions.find((session) => session.pid === pid)
    if (target === undefined) throw new Error('That session is no longer running.')
    let token = ''
    try {
      token = new URL(target.url).searchParams.get('token') ?? ''
    } catch {
      token = ''
    }
    if (token === '') throw new Error('That session did not publish a launch token.')
    const localPort = await freePort(DEFAULT_PORT_START)
    const local = await localVersion()
    const session = {
      host,
      state: 'connected',
      localPort,
      remotePort: target.port,
      url: undefined,
      remoteVersion: null,
      localVersion: local.version,
      startedAt: target.startedAt ?? Date.now(),
      stderr: '',
      tunnel: undefined,
      remoteChild: undefined,
      error: undefined,
      attachedPid: pid,
    }
    session.tunnel = await startTunnel(host, localPort, target.port, session)
    session.url = `http://127.0.0.1:${String(localPort)}/?token=${token}`
    attachedSessions.set(`${host}:${pid}`, session)
    return { host, pid, url: session.url, localPort, remotePort: target.port }
  }

  /**
   * Kill one published session on a host and drop a tunnel to it.
   * @param {string} rawHost - SSH destination.
   * @param {number} pid - the target process id.
   */
  async function killRemoteSession(rawHost, pid) {
    const host = requireHost(rawHost)
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Choose a running session to kill.')
    const probed = await probeDsh(host)
    if (probed.sshError !== undefined) throw new Error(`SSH to ${host} failed: ${probed.sshError}`)
    const prefix = probed.prefix ?? 'bash -lc'
    const result = await runSsh(
      host,
      remoteCommand(prefix, `kill ${String(pid)} 2>/dev/null; rm -f "$HOME/.dsh/remote-dsh/run/${String(pid)}.json"; echo KILLED`),
      { timeoutMs: 30_000 },
    )
    if (result.code !== 0) throw new Error(`Could not kill session ${String(pid)} on ${host}: ${errorDetail(result.stderr || result.stdout)}`)
    const key = `${host}:${pid}`
    const session = attachedSessions.get(key)
    if (session !== undefined) {
      await killSession(session)
      attachedSessions.delete(key)
    }
    return { host, pid }
  }

  /**
   * Star or unstar one host.
   * @param {string} rawHost - SSH destination.
   * @param {boolean} [on] - true to star, false to unstar.
   */
  async function favorite(rawHost, on = true) {
    const host = requireHost(rawHost)
    const state = await readSavedState()
    const starred = state.favorites.includes(host)
    if (on === true && !starred) state.favorites.push(host)
    if (on === false && starred) state.favorites = state.favorites.filter((entry) => entry !== host)
    await writeSavedState(state)
    return { favorites: state.favorites }
  }

  /**
   * Run one ssh command to completion with a bounded buffer.
   * @param {string} host - SSH destination.
   * @param {string} command - remote command string.
   * @param {{ timeoutMs?: number }} [runOptions] - per-command timeout.
   */
  function runSsh(host, command, runOptions = {}) {
    return runSshWithRetry(host, command, runOptions)
  }

  /**
   * Retry one ssh command once when the TCP/ssh handshake itself was reset,
   * which a rate-limiting sshd or a flaky link produces.
   */
  async function runSshWithRetry(host, command, runOptions = {}) {
    const first = await runSshOnce(host, command, runOptions)
    if (first.code === 255 && /kex_exchange_identification|Connection reset|Connection closed|Connection reopened|Connection timed out|Connection refused/i.test(first.stderr)) {
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      return runSshOnce(host, command, runOptions)
    }
    return first
  }

  function runSshOnce(host, command, runOptions = {}) {
    const timeoutMs = runOptions.timeoutMs ?? VERSION_TIMEOUT_MS
    return new Promise((resolve) => {
      let stdout = ''
      let stderr = ''
      let settled = false
      let timer
      const child = (() => {
        try {
          return spawnProcess('ssh', [...SSH_BASE, host, command], { stdio: ['ignore', 'pipe', 'pipe'] })
        } catch (error) {
          resolve({ code: -1, stdout, stderr: String(error?.message ?? error), timedOut: false })
          return undefined
        }
      })()
      if (child === undefined) return
      const finish = (result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      }
      timer = setTimeout(() => {
        try {
          child.kill('SIGTERM')
        } catch {
          // The child is already gone.
        }
        finish({
          code: -1,
          stdout,
          stderr: `${tail(stderr)} (stopped after ${Math.round(timeoutMs / 1000)}s)`,
          timedOut: true,
        })
      }, timeoutMs)
      child.stdout?.on('data', (chunk) => {
        stdout = tail(stdout + String(chunk), 64_000)
      })
      child.stderr?.on('data', (chunk) => {
        stderr = tail(stderr + String(chunk), 64_000)
      })
      child.on('error', (error) => {
        finish({ code: -1, stdout, stderr: `${tail(stderr)}\n${error.message}`, timedOut: false })
      })
      child.on('close', (code) => {
        finish({ code, stdout, stderr, timedOut: false })
      })
    })
  }

  /**
   * Locate the running dsh package without trusting a single environment
   * variable: a profile launched by the CLI often has no `DSH_INSTALL_DIR`, but
   * `process.argv[1]` is the `dsh` launcher, a symlink into that package.
   * @returns {Promise<{ version: string, installDir: string } | null>}
   */
  async function installedManifest() {
    /** @type {string[]} */
    const roots = []
    const explicit = environment.DSH_INSTALL_DIR
    if (typeof explicit === 'string' && explicit !== '') roots.push(explicit)
    const entry = process.argv[1]
    if (typeof entry === 'string' && entry !== '') {
      let start = entry
      try {
        start = await realpath(entry)
      } catch {
        // Keep the unresolved path and try its directory anyway.
      }
      let directory = dirname(start)
      for (let depth = 0; depth < 6; depth += 1) {
        roots.push(directory)
        const parent = dirname(directory)
        if (parent === directory) break
        directory = parent
      }
    }
    for (const root of roots) {
      try {
        const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
        if (manifest?.name === '@deepseek-ai/dsh' && typeof manifest.version === 'string') {
          return { version: manifest.version, installDir: root }
        }
      } catch {
        // Not this directory; keep walking.
      }
    }
    return null
  }

  /**
   * Read the version this installation reports.
   * @returns {Promise<{ version: string | null, installDir?: string, reason?: string }>}
   */
  async function localVersion() {
    const manifest = await installedManifest()
    if (manifest !== null) return manifest
    return {
      version: null,
      reason: 'cannot find the running DSH package next to this process (set DSH_INSTALL_DIR to override)',
    }
  }

  /**
   * Find the remote PATH prefix that can run `dsh`, plus its version.
   * @param {string} host - SSH destination.
   */
  async function probeDsh(host) {
    /** @type {string[]} */
    const attempts = []
    for (const prefix of PATH_PROBES) {
      const result = await runSsh(host, remoteCommand(prefix, 'dsh --version'))
      if (result.code === 255) {
        return { prefix: null, version: null, sshError: tail(result.stderr || result.stdout, 800), attempts }
      }
      const match = VERSION_LINE.exec(result.stdout)
      if (result.code === 0 && match !== null) return { prefix, version: match[1], attempts }
      attempts.push(`${prefix === '' ? 'login PATH' : prefix} → exit ${String(result.code)}${result.stderr.trim() === '' ? '' : `: ${tail(result.stderr.trim(), 200)}`}`)
    }
    return { prefix: null, version: null, attempts }
  }

  /**
   * Parse the locate script's `key=value` lines.
   * @param {string} text - script output.
   */
  function parseLocate(text) {
    const facts = { dsh: '', real: '', npm: '', pnpm: '', brew: '', cask: '' }
    for (const line of String(text).split('\n')) {
      const index = line.indexOf('=')
      if (index <= 0) continue
      const key = line.slice(0, index).trim()
      if (key in facts) facts[key] = line.slice(index + 1).trim()
    }
    return facts
  }

  /**
   * Ask a host how `dsh` is installed there and what it has to manage packages.
   * @param {string} host - SSH destination.
   * @param {string | null} [prefix] - the PATH prefix the version probe found.
   */
  async function detectInstallation(host, prefix) {
    const candidates = prefix === null || prefix === undefined ? ['', 'bash -lc'] : [prefix, '', 'bash -lc']
    for (const candidate of candidates) {
      const result = await runSsh(host, remoteCommand(candidate, LOCATE_SCRIPT), { timeoutMs: 30_000 })
      if (result.code === 255) continue
      const facts = parseLocate(result.stdout)
      if (facts.dsh !== '' || facts.real !== '' || facts.npm !== '' || facts.pnpm !== '' || facts.brew !== '') {
        return facts
      }
    }
    return parseLocate('')
  }

  /**
   * Concrete commands a user can run on a host that has no DSH yet.
   * @param {{ npm: boolean, pnpm: boolean }} tools - detected package managers.
   */
  function installHintsFor(tools) {
    const hints = []
    if (tools.npm) hints.push('npm install -g @deepseek-ai/dsh')
    if (tools.pnpm) hints.push('pnpm add -g @deepseek-ai/dsh')
    hints.push('install the DeepSeek Harness app (DMG from deepseek.com) or install Node.js first')
    return hints
  }

  /**
   * What to do when this plugin cannot update an installed DSH itself.
   * @param {string} channel - classified install channel.
   * @param {{ brew: boolean }} tools - detected package managers.
   */
  function updateHintFor(channel, tools) {
    if (channel === 'app') {
      return 'That machine runs the CLI bundled inside the DeepSeek Harness app. Update the app on that machine (or install a newer DMG), then check again.'
    }
    if (channel === 'brew') {
      return tools.brew
        ? 'Homebrew is present but no DeepSeek cask is installed; update DSH there with brew or its own package manager.'
        : 'This looks like a Homebrew installation; run brew upgrade on that machine.'
    }
    if (channel === 'unknown') {
      return 'This plugin does not recognise how DSH was installed on that machine; update it there manually.'
    }
    return null
  }

  /**
   * Probe one host and remember what was learned.
   * @param {string} rawHost - SSH destination from the user.
   */
  async function check(rawHost) {
    const host = requireHost(rawHost)
    const local = await localVersion()
    const probed = await probeDsh(host)
    const facts = await detectInstallation(host, probed.prefix)
    const install = classifyInstallation(facts)
    let comparison = 'unknown'
    if (local.version !== null && probed.version !== null) {
      const order = compareVersions(local.version, probed.version)
      comparison = order === 0 ? 'same' : order < 0 ? 'local-older' : 'local-newer'
    }
    const report = {
      host,
      sshOk: probed.sshError === undefined,
      ...(probed.sshError === undefined ? {} : { sshError: probed.sshError }),
      remoteInstalled: probed.version !== null,
      remoteVersion: probed.version,
      localVersion: local.version,
      ...(local.reason === undefined ? {} : { localReason: local.reason }),
      comparison,
      attempts: probed.attempts,
      prefix: probed.prefix,
      channel: probed.version === null ? 'missing' : install.channel,
      installPath: install.installPath,
      tools: install.tools,
      cask: install.cask,
      canUpdate: probed.version !== null && (install.channel === 'npm' || install.channel === 'pnpm' || (install.channel === 'brew' && install.cask !== null)),
      updateHint: probed.version === null ? null : updateHintFor(install.channel, install.tools),
      installHints: probed.version === null ? installHintsFor(install.tools) : [],
      checkedAt: Date.now(),
    }
    reports.set(host, report)
    return report
  }

  /**
   * Every host this plugin can offer, merged from `~/.ssh/config` and the page.
   * Cheap: reads two files and the in-memory report cache; it never runs SSH.
   */
  async function hosts() {
    const config = await collectSshHosts({ home })
    const state = await readSavedState()
    const saved = state.hosts
    const order = [...new Set([...config.hosts, ...saved])]
    const local = await localVersion()
    return {
      hosts: order.map((host) => {
        const session = sessions.get(host)
        const report = reports.get(host)
        return {
          host,
          source: config.hosts.includes(host) ? 'ssh-config' : 'saved',
          favorite: state.favorites.includes(host),
          state: session?.state ?? 'idle',
          localVersion: local.version,
          ...(local.reason === undefined ? {} : { localReason: local.reason }),
          remoteVersion: session?.remoteVersion ?? report?.remoteVersion ?? null,
          comparison: report?.comparison ?? 'unknown',
          ...(session?.url === undefined ? {} : { url: session.url }),
          ...(session?.error === undefined ? {} : { error: session.error }),
          ...(report?.sshOk === undefined ? {} : { sshOk: report.sshOk }),
          ...(report?.remoteInstalled === undefined ? {} : { remoteInstalled: report.remoteInstalled }),
          ...(report?.checkedAt === undefined ? {} : { checkedAt: report.checkedAt }),
          ...(report?.channel === undefined ? {} : { channel: report.channel }),
          ...(report?.canUpdate === undefined ? {} : { canUpdate: report.canUpdate }),
          ...(report?.updateHint === undefined || report.updateHint === null ? {} : { updateHint: report.updateHint }),
          ...(report?.installHints === undefined || report.installHints.length === 0 ? {} : { installHints: report.installHints }),
          ...(report?.installPath === undefined || report.installPath === null ? {} : { installPath: report.installPath }),
        }
      }),
      saved,
      favorites: state.favorites,
      capabilities: ['installDetection', 'killAll', 'favorites', 'syncGit', 'syncInstall', 'sessionStatus', 'sessions', 'detach'],
      sshConfig: { path: config.path, ...(config.error === undefined ? {} : { error: config.error }) },
    }
  }

  /**
   * Validate and normalize one SSH destination.
   * @param {unknown} value - user input.
   * @returns {string} the destination.
   */
  function requireHost(value) {
    const host = typeof value === 'string' ? value.trim() : ''
    if (!isSafeHost(host)) {
      throw new Error('Enter an SSH host name, alias, or user@host (letters, digits, dot, dash, underscore, colon).')
    }
    return host
  }

  /**
   * A short, shell-safe identity for one remote launch.
   * @returns {string} the id used in the remote pid file name.
   */
  function launchId() {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }

  /**
   * Ask a host for free loopback ports until one binds.
   * @param {number} start - first port to try.
   * @returns {Promise<number>} a free port.
   */
  async function freePort(start) {
    for (let port = start; port < start + LOCAL_PORT_ATTEMPTS; port += 1) {
      if (await canBind(port)) return port
    }
    throw new Error(`No free local port between ${start} and ${start + LOCAL_PORT_ATTEMPTS - 1}.`)
  }

  /**
   * Whether this process can listen on one loopback port.
   * @param {number} port - candidate port.
   * @returns {Promise<boolean>} true when the port is free.
   */
  function canBind(port) {
    return new Promise((resolve) => {
      const server = createServer()
      server.once('error', () => {
        resolve(false)
      })
      server.once('listening', () => {
        server.close(() => {
          resolve(true)
        })
      })
      server.listen({ host: '127.0.0.1', port })
    })
  }

  /**
   * Wait until a forwarded loopback port answers TCP.
   * @param {number} port - local forwarded port.
   * @param {number} timeoutMs - budget.
   */
  function waitForPort(port, timeoutMs) {
    const deadline = Date.now() + timeoutMs
    return new Promise((resolve, reject) => {
      let settled = false
      const settle = (error) => {
        if (settled) return
        settled = true
        if (error === undefined) resolve()
        else reject(error)
      }
      const attempt = () => {
        if (settled) return
        if (Date.now() > deadline) {
          settle(new Error(`The tunnel on 127.0.0.1:${port} did not become reachable.`))
          return
        }
        const socket = netConnect({ host: '127.0.0.1', port })
        socket.setTimeout(1_500)
        socket.once('connect', () => {
          socket.destroy()
          settle()
        })
        socket.once('error', () => {
          socket.destroy()
          setTimeout(attempt, 250)
        })
        socket.once('timeout', () => {
          socket.destroy()
          setTimeout(attempt, 250)
        })
      }
      attempt()
    })
  }

  /**
   * Start the remote Web GUI and resolve once it announces its URL.
   *
   * The launch writes its own pid file and `exec`s the CLI, so this plugin can
   * stop the far end later even when ssh's hang-up does not reach it (macOS
   * keeps the child alive, for example), and so the pid file always names the
   * process that is actually listening.
   * @param {string} host - SSH destination.
   * @param {string | null} prefix - the working PATH prefix.
   * @param {Record<string, any>} session - mutable session record.
   */
  function startRemoteGui(host, prefix, session) {
    return new Promise((resolve, reject) => {
      const launch = [
        `mkdir -p "${PID_DIR}"`,
        `echo $$ > "${PID_DIR}/${session.id}.pid"`,
        'exec env DSH_REMOTE_DASH=1 dsh --profile web --no-open --port 0',
      ].join(' && ')
      const command = remoteCommand(prefix ?? '', launch)
      let child
      try {
        child = spawnProcess('ssh', [...SSH_BASE, ...SSH_KEEPALIVE, host, command], {
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (error) {
        reject(new Error(`Could not start ssh: ${error?.message ?? error}`))
        return
      }
      session.launched = true
      let buffer = ''
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try {
          child.kill('SIGTERM')
        } catch {
          // Already gone.
        }
        reject(new Error(
          `The remote DSH did not announce a URL within ${Math.round(ANNOUNCE_TIMEOUT_MS / 1000)}s.`
          + (session.stderr === '' ? '' : ` It said: ${tail(session.stderr, 600)}`),
        ))
      }, ANNOUNCE_TIMEOUT_MS)
      child.stdout?.on('data', (chunk) => {
        buffer = tail(buffer + String(chunk), 64_000)
        if (settled) return
        const announced = parseAnnouncedUrl(buffer)
        if (announced === null) return
        settled = true
        clearTimeout(timer)
        session.remoteChild = child
        resolve(announced)
      })
      child.stderr?.on('data', (chunk) => {
        session.stderr = tail(session.stderr + String(chunk), LOG_TAIL)
      })
      child.on('error', (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(new Error(`Could not start ssh: ${error.message}`))
      })
      child.on('close', (code) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(new Error(
            `The remote DSH exited before announcing a URL (exit ${String(code)}).`
            + (session.stderr === '' ? '' : ` It said: ${tail(session.stderr, 800)}`),
          ))
          return
        }
        // A live connection lost its remote end: mark it, keep the record.
        if (session.state === 'connected') {
          session.state = 'failed'
          session.error = `The remote DSH exited (code ${String(code)}).`
          session.url = undefined
          void stopRemoteGui(session.host, session.prefix, session.id)
        }
      })
    })
  }

  /**
   * Forward one loopback port to the remote GUI port.
   * @param {string} host - SSH destination.
   * @param {number} localPort - port on this machine.
   * @param {number} remotePort - port on the remote loopback.
   * @param {Record<string, any>} session - mutable session record.
   */
  async function startTunnel(host, localPort, remotePort, session) {
    const args = [
      ...SSH_BASE,
      ...SSH_KEEPALIVE,
      '-o', 'ExitOnForwardFailure=yes',
      '-N',
      '-L', `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
      host,
    ]
    let child
    try {
      child = spawnProcess('ssh', args, { stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      throw new Error(`Could not start the tunnel: ${error?.message ?? error}`)
    }
    let stderr = ''
    let exited = false
    child.stderr?.on('data', (chunk) => {
      stderr = tail(stderr + String(chunk), LOG_TAIL)
      session.stderr = tail(session.stderr + String(chunk), LOG_TAIL)
    })
    child.on('close', (code) => {
      exited = true
      if (session.state === 'connected') {
        session.state = 'failed'
        session.error = `The tunnel closed (code ${String(code)}).`
        session.url = undefined
        void stopRemoteGui(session.host, session.prefix, session.id)
      }
    })
    try {
      await waitForPort(localPort, 15_000)
    } catch (error) {
      try {
        child.kill('SIGTERM')
      } catch {
        // Already gone.
      }
      throw new Error(
        `${error.message}${exited || stderr === '' ? '' : ` ssh said: ${tail(stderr, 600)}`}`,
      )
    }
    return child
  }

  /** Whether a string is a plain package version, never a spec or flag. */
  function isVersionLiteral(value) {
    return typeof value === 'string' && /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/.test(value)
  }

  /**
   * Run one local npm subcommand through a plugin-owned cache directory.
   *
   * `~/.npm` is sometimes root-owned (a known npm bug), which makes every
   * install fail with EACCES; retrying with our own cache keeps the update path
   * usable without touching the user's npm state.
   * @param {string[]} args - npm arguments.
   * @param {{ timeoutMs?: number }} [runOptions] - execution options.
   */
  async function npmLocal(args, runOptions = {}) {
    const cacheDir = join(home, '.cache', 'dsh-remote-dsh-npm')
    const timeoutMs = runOptions.timeoutMs ?? VERSION_TIMEOUT_MS
    const withCache = await runCommand(localNpm(), [...args, '--cache', cacheDir], { cwd: home, timeoutMs })
    if (withCache.code === 0) return withCache
    const plain = await runCommand(localNpm(), args, { cwd: home, timeoutMs })
    if (plain.code === 0) return plain
    return {
      ...plain,
      stderr: `${tail(withCache.stderr, 600)} | ${tail(plain.stderr, 600)}`,
    }
  }

  /**
   * The version npm publishes as `latest`, or null when the registry cannot be
   * asked.
   */
  async function latestPublishedHere() {
    const result = await npmLocal(['view', '@deepseek-ai/dsh', 'version'])
    return VERSION_LINE.exec(result.stdout)?.[1] ?? null
  }

  /**
   * The version npm publishes as `latest` on a remote host, or null.
   * @param {string} host - SSH destination.
   * @param {string | null} prefix - the working PATH prefix.
   */
  async function latestPublishedThere(host, prefix) {
    const result = await runSsh(
      host,
      remoteCommand(prefix ?? '', 'npm view @deepseek-ai/dsh version'),
      { timeoutMs: 60_000 },
    )
    return VERSION_LINE.exec(result.stdout)?.[1] ?? null
  }

  /**
   * Install or update the global DSH package on a remote host through one
   * package manager.
   * @param {string} host - SSH destination.
   * @param {string | null} prefix - the working PATH prefix.
   * @param {string} [version] - exact version, or `latest`.
   * @param {'npm' | 'pnpm' | 'auto'} [manager] - the package manager to use.
   */
  async function installRemote(host, prefix, version = 'latest', manager = 'auto') {
    const spec = `@deepseek-ai/dsh@${isVersionLiteral(version) ? version : 'latest'}`
    const commands = manager === 'pnpm'
      ? [`pnpm add -g ${spec}`]
      : manager === 'npm'
        ? [`npm install -g ${spec} --no-fund --no-audit`]
        : [`npm install -g ${spec} --no-fund --no-audit`, `pnpm add -g ${spec}`]
    const attempts = []
    for (const command of commands) {
      const result = await runSsh(host, remoteCommand(prefix ?? '', command), { timeoutMs: UPDATE_TIMEOUT_MS })
      if (result.code === 0) {
        return { manager: command.startsWith('npm') ? 'npm' : 'pnpm', output: tail(result.stdout, 4000) }
      }
      attempts.push(`${command.split(' ')[0]}: ${tail((result.stderr || result.stdout).trim(), 400)}`)
    }
    throw new Error(`Could not install DSH on ${host}. ${attempts.join(' | ')}`)
  }

  /**
   * Update the remote DSH through the route that installed it. Resolves the
   * published version first, so an explicit update can never replace a newer
   * prerelease with an older stable release.
   * @param {string} rawHost - SSH destination.
   */
  async function updateRemote(rawHost) {
    const host = requireHost(rawHost)
    const before = await check(host)
    if (before.sshOk !== true) {
      throw new Error(`SSH to ${host} failed: ${before.sshError ?? 'unknown error'}`)
    }
    if (before.remoteInstalled !== true) {
      const hints = Array.isArray(before.installHints) ? before.installHints : []
      throw new Error(
        `DeepSeek Harness is not installed on ${host}. Install it on that machine before updating.`
        + (hints.length === 0 ? '' : ` Install with: ${hints.join('; ')}.`),
      )
    }
    if (before.channel === 'app' || before.channel === 'unknown') {
      throw new Error(before.updateHint ?? `This plugin cannot update the DSH installed on ${host}.`)
    }
    if (before.channel === 'brew') {
      if (typeof before.cask !== 'string' || !/^[A-Za-z0-9._@/-]+$/.test(before.cask)) {
        throw new Error(before.updateHint ?? `No DeepSeek Homebrew cask was found on ${host}.`)
      }
      const result = await runSsh(
        host,
        remoteCommand(before.prefix ?? '', `brew upgrade --cask ${before.cask}`),
        { timeoutMs: UPDATE_TIMEOUT_MS },
      )
      if (result.code !== 0) {
        throw new Error(`Homebrew could not upgrade ${before.cask} on ${host}: ${tail((result.stderr || result.stdout).trim(), 800)}`)
      }
      const afterBrew = await check(host)
      return {
        host,
        before: before.remoteVersion,
        after: afterBrew.remoteVersion,
        manager: 'brew',
        output: tail(result.stdout, 4000),
        unchanged: afterBrew.remoteVersion === before.remoteVersion,
      }
    }
    const manager = before.channel === 'pnpm' ? 'pnpm' : 'npm'
    const latest = await latestPublishedThere(host, before.prefix)
    if (before.remoteVersion !== null && latest !== null && compareVersions(latest, before.remoteVersion) <= 0) {
      return {
        host,
        before: before.remoteVersion,
        after: before.remoteVersion,
        manager,
        unchanged: true,
        note: `npm publishes ${latest} as latest; that machine already has it.`,
      }
    }
    const installed = await installRemote(host, before.prefix, latest ?? 'latest', manager)
    const after = await check(host)
    return {
      host,
      before: before.remoteVersion,
      after: after.remoteVersion,
      manager: installed.manager,
      output: installed.output,
      unchanged: after.remoteVersion === before.remoteVersion,
    }
  }

  /**
   * Install or update the DSH package this process is running from.
   * The running process keeps its loaded code; a restart picks up the new one.
   * Resolves the published version first, so an explicit update can never
   * replace a newer prerelease with an older stable release.
   */
  async function updateLocal() {
    const before = await localVersion()
    const latest = await latestPublishedHere()
    if (before.version !== null && latest !== null && compareVersions(latest, before.version) <= 0) {
      return {
        before: before.version,
        after: before.version,
        unchanged: true,
        note: `npm publishes ${latest} as latest; this installation already has ${before.version}.`,
      }
    }
    const result = await npmLocal(
      ['install', '-g', `@deepseek-ai/dsh@${latest ?? 'latest'}`, '--no-fund', '--no-audit'],
      { timeoutMs: UPDATE_TIMEOUT_MS },
    )
    if (result.code !== 0) {
      throw new Error(`Updating this installation failed: ${tail((result.stderr || result.stdout).trim(), 800)}`)
    }
    reports.clear()
    const after = await localVersion()
    return {
      before: before.version,
      after: after.version,
      unchanged: before.version === after.version,
      output: tail(result.stdout, 4000),
      note: 'Restart dsh to run the new version; this process keeps the code it started with.',
    }
  }

  /**
   * The npm executable that belongs to the Node runtime running this process.
   * @returns {string} a command name or absolute path.
   */
  function localNpm() {
    const bin = dirname(process.execPath)
    for (const candidate of [join(bin, 'npm'), join(bin, 'npm.cmd')]) {
      if (existsSync(candidate)) return candidate
    }
    return 'npm'
  }

  /**
   * Run one local command to completion.
   * @param {string} command - executable.
   * @param {string[]} args - arguments.
   * @param {{ cwd?: string, timeoutMs?: number }} [runOptions] - execution options.
   */
  function runCommand(command, args, runOptions = {}) {
    const timeoutMs = runOptions.timeoutMs ?? VERSION_TIMEOUT_MS
    return new Promise((resolve) => {
      let stdout = ''
      let stderr = ''
      let settled = false
      let timer
      let child
      try {
        child = spawnProcess(command, args, { cwd: runOptions.cwd, stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (error) {
        resolve({ code: -1, stdout, stderr: String(error?.message ?? error), timedOut: false })
        return
      }
      const finish = (result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      }
      timer = setTimeout(() => {
        try {
          child.kill('SIGTERM')
        } catch {
          // Already gone.
        }
        finish({ code: -1, stdout, stderr: `${tail(stderr)} (stopped after ${Math.round(timeoutMs / 1000)}s)`, timedOut: true })
      }, timeoutMs)
      child.stdout?.on('data', (chunk) => {
        stdout = tail(stdout + String(chunk), 64_000)
      })
      child.stderr?.on('data', (chunk) => {
        stderr = tail(stderr + String(chunk), 64_000)
      })
      child.on('error', (error) => {
        finish({ code: -1, stdout, stderr: `${tail(stderr)}\n${error.message}`, timedOut: false })
      })
      child.on('close', (code) => {
        finish({ code, stdout, stderr, timedOut: false })
      })
    })
  }

  /**
   * Establish the tunnel and remote GUI for one host. This never installs or
   * updates anything: a host without DSH is reported, not modified.
   * @param {string} host - SSH destination.
   * @param {{ portStart?: number }} connectOptions
   */
  async function startConnection(host, connectOptions) {
    const report = await check(host)
    if (report.sshOk !== true) {
      throw new Error(`SSH to ${host} failed: ${report.sshError ?? 'unknown error'}`)
    }
    if (report.remoteInstalled !== true) {
      const hints = Array.isArray(report.installHints) ? report.installHints : []
      throw new Error(
        `DeepSeek Harness is not installed on ${host}. Install it on that machine before trying to connect.`
        + (hints.length === 0 ? '' : ` Install with: ${hints.join('; ')}.`),
      )
    }
    const prefix = report.prefix
    const remoteVersion = report.remoteVersion

    const local = await localVersion()
    const localPort = await freePort(connectOptions.portStart ?? DEFAULT_PORT_START)
    const session = {
      host,
      id: launchId(),
      prefix,
      launched: false,
      state: 'starting',
      localPort,
      remotePort: null,
      url: undefined,
      remoteVersion,
      localVersion: local.version,
      startedAt: Date.now(),
      stderr: '',
      tunnel: undefined,
      remoteChild: undefined,
      error: undefined,
    }
    sessions.set(host, session)
    try {
      const announced = await startRemoteGui(host, prefix, session)
      session.remotePort = announced.port
      session.tunnel = await startTunnel(host, localPort, announced.port, session)
      session.state = 'connected'
      session.url = `http://127.0.0.1:${String(localPort)}/?token=${announced.token}`
      await rememberIfNeeded(host)
      return view(session)
    } catch (error) {
      await killSession(session)
      sessions.delete(host)
      throw error
    }
  }

  /**
   * Keep a host typed on the page even when it is not in `~/.ssh/config`.
   * @param {string} host - SSH destination.
   */
  async function rememberIfNeeded(host) {
    const state = await readSavedState()
    if (state.hosts.includes(host)) return
    const config = await collectSshHosts({ home })
    if (config.hosts.includes(host)) return
    state.hosts.push(host)
    await writeSavedState(state)
  }

  /**
   * Connect, reusing a live session for the same host.
   * @param {string} rawHost - SSH destination.
   * @param {{ autoUpdateRemote?: boolean, portStart?: number, installRemote?: boolean }} [connectOptions]
   */
  async function connect(rawHost, connectOptions = {}) {
    const host = requireHost(rawHost)
    if (disposed) throw new Error('The plugin is no longer active.')
    const existing = sessions.get(host)
    if (existing !== undefined && existing.state === 'connected') return view(existing)
    const inflight = pending.get(host)
    if (inflight !== undefined) return inflight
    const task = startConnection(host, { ...(Number.isSafeInteger(connectOptions.portStart) ? { portStart: connectOptions.portStart } : {}) })
    pending.set(host, task)
    try {
      return await task
    } finally {
      pending.delete(host)
    }
  }

  /**
   * Stop every DSH Web session on a host, including ones this plugin did not
   * start, and clear its launch pid files. The Desktop app's own host process is
   * not a `--profile web` process, so it keeps running.
   * @param {string} rawHost - SSH destination.
   */
  async function killAllSessions(rawHost) {
    const host = requireHost(rawHost)
    const probed = await probeDsh(host)
    if (probed.sshError !== undefined) {
      throw new Error(`SSH to ${host} failed: ${probed.sshError}`)
    }
    const prefix = probed.prefix ?? 'bash -lc'
    const result = await runSsh(host, remoteCommand(prefix, KILL_SCRIPT), { timeoutMs: 60_000 })
    if (result.code === 255) {
      throw new Error(`SSH to ${host} failed: ${tail(result.stderr || result.stdout, 600)}`)
    }
    const killed = Number(/killed=(\d+)/.exec(result.stdout)?.[1] ?? 0)
    const pids = [...String(result.stdout).matchAll(/^PID (\d+)$/gmu)].map((match) => Number(match[1]))
    const session = sessions.get(host)
    if (session !== undefined) {
      session.state = 'stopped'
      const children = [session.tunnel, session.remoteChild].filter((child) => child !== undefined)
      session.tunnel = undefined
      session.remoteChild = undefined
      await Promise.all(children.map((child) => stopChild(child)))
      sessions.delete(host)
    }
    return { host, killed, pids }
  }

  /**
   * Stop the tunnel and the remote GUI this plugin started.
   * @param {string} rawHost - SSH destination.
   */
  async function disconnect(rawHost) {
    const host = typeof rawHost === 'string' ? rawHost.trim() : ''
    const session = sessions.get(host)
    if (session === undefined) return { stopped: false }
    await killSession(session)
    sessions.delete(host)
    return { stopped: true }
  }

  /**
   * Add a host to the page list (it may already come from `~/.ssh/config`).
   * @param {string} rawHost - SSH destination.
   */
  async function remember(rawHost) {
    const host = requireHost(rawHost)
    const state = await readSavedState()
    if (!state.hosts.includes(host)) {
      state.hosts.push(host)
      await writeSavedState(state)
    }
    return { saved: state.hosts, favorites: state.favorites }
  }

  /**
   * Remove a page-added host from the list; `~/.ssh/config` is never touched.
   * @param {string} rawHost - SSH destination.
   */
  async function forget(rawHost) {
    const host = typeof rawHost === 'string' ? rawHost.trim() : ''
    const state = await readSavedState()
    state.hosts = state.hosts.filter((entry) => entry !== host)
    state.favorites = state.favorites.filter((entry) => entry !== host)
    await writeSavedState(state)
    return { saved: state.hosts, favorites: state.favorites }
  }

  /**
   * Kill the remote GUI this plugin started, identified by its pid file.
   * @param {string} host - SSH destination.
   * @param {string | null} prefix - the PATH prefix used for the launch.
   * @param {string} id - the launch id used in the pid file name.
   */
  async function stopRemoteGui(host, prefix, id) {
    const script = [
      `p=$(cat "${PID_DIR}/${id}.pid" 2>/dev/null)`,
      'if [ -n "$p" ]; then kill "$p" 2>/dev/null; sleep 1; kill -9 "$p" 2>/dev/null; fi',
      `rm -f "${PID_DIR}/${id}.pid"`,
    ].join('; ')
    await runSsh(host, remoteCommand(prefix ?? '', script), { timeoutMs: 15_000 })
  }

  /**
   * Terminate both ssh children of a session, then the remote GUI it started.
   * @param {Record<string, any>} session - the session record.
   */
  async function killSession(session) {
    session.state = 'stopped'
    const children = [session.tunnel, session.remoteChild].filter((child) => child !== undefined)
    session.tunnel = undefined
    session.remoteChild = undefined
    await Promise.all(children.map((child) => stopChild(child)))
    if (session.launched === true && typeof session.id === 'string' && typeof session.host === 'string') {
      await stopRemoteGui(session.host, session.prefix, session.id).catch((error) => {
        log(`could not stop the remote DSH for ${session.host}: ${error?.message ?? error}`)
      })
    }
  }

  /**
   * Terminate one child process, escalating to SIGKILL.
   * @param {import('node:child_process').ChildProcess} child - the child.
   */
  function stopChild(child) {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // Already gone.
        }
        resolve()
      }, 4_000)
      child.once('close', () => {
        clearTimeout(timer)
        resolve()
      })
      try {
        child.kill('SIGTERM')
      } catch {
        clearTimeout(timer)
        resolve()
      }
    })
  }

  /** Public view of a session record. */
  function view(session) {
    return {
      host: session.host,
      state: session.state,
      ...(session.url === undefined ? {} : { url: session.url }),
      localPort: session.localPort,
      remotePort: session.remotePort,
      remoteVersion: session.remoteVersion,
      localVersion: session.localVersion,
      startedAt: session.startedAt,
      ...(session.error === undefined ? {} : { error: session.error }),
    }
  }

  /** Public view of every session this process knows about. */
  function sessionsView() {
    return [...sessions.values()].map((session) => view(session))
  }

  /** Kill every child; called on plugin unload and Host shutdown. */
  async function dispose() {
    disposed = true
    await Promise.all([...sessions.values()].map((session) => killSession(session)))
    sessions.clear()
  }

  return {
    hosts,
    check,
    connect,
    disconnect,
    killAllSessions,
    favorite,
    syncInventory,
    exportSyncBundle,
    syncInstall,
    syncPull,
    remoteSessions,
    listRemoteSessions,
    attachRemoteSession,
    killRemoteSession,
    remember,
    forget,
    updateRemote,
    updateLocal,
    sessions: sessionsView,
    dispose,
  }
}

/**
 * Read a bounded JSON request body.
 * @param {import('node:http').IncomingMessage} request - the HTTP request.
 */
async function readJson(request) {
  const chunks = []
  let total = 0
  for await (const chunk of request) {
    total += chunk.length
    if (total > BODY_LIMIT) throw new Error('The request body is too large.')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  return JSON.parse(text)
}

/**
 * Mount the engine: browser routes and the agent tool.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host context.
 */
export function apply(ctx) {
  const engine = createEngine({
    log: (message) => {
      ctx.logger?.info?.(`remote-dsh: ${message}`)
    },
  })
  ctx.effect(() => () => {
    void engine.dispose()
  }, 'remote-dsh: ssh and tunnel children')

  /**
   * The launch URL for this listener. DSH 0.2.x exposed it on Connection; 0.3
   * emits `webserver/entry-url` and the Token provider appends the signed URL.
   */
  function launchUrl(origin) {
    const connection = ctx.connection
    if (connection !== undefined && typeof connection.authenticatedUrl === 'function') {
      return connection.authenticatedUrl(origin)
    }
    try {
      const entries = []
      ctx.emit(ctx.webServer, 'webserver/entry-url', origin, entries)
      const root = new URL(origin)
      for (const candidate of entries) {
        try {
          const parsed = new URL(candidate.url)
          if (parsed.origin === root.origin && parsed.pathname === root.pathname && parsed.searchParams.getAll('token').length === 1) {
            return candidate.url
          }
        } catch {
          // A malformed entry from another plugin is ignored.
        }
      }
    } catch {
      // Not ready yet; the caller retries.
    }
    return null
  }

  const runRecordPath = join(harnessHome(), 'remote-dsh', 'run', `${process.pid}.json`)
  let runRecordTimer
  let runRecordStopped = false
  async function publishRunRecord() {
    if (runRecordStopped) return
    try {
      const origin = ctx.webServer.getOrigin()
      const url = launchUrl(origin)
      if (url === null) throw new Error('the launch URL is not available yet')
      const snap = sessionSnapshot(origin)
      await mkdir(dirname(runRecordPath), { recursive: true, mode: 0o700 })
      await writeFile(runRecordPath, `${JSON.stringify({ ...snap, url })}\n`, { mode: 0o600 })
    } catch {
      if (!runRecordStopped) runRecordTimer = setTimeout(() => { void publishRunRecord() }, 1_000)
    }
  }
  void publishRunRecord()
  ctx.effect(() => () => {
    runRecordStopped = true
    clearTimeout(runRecordTimer)
    void unlink(runRecordPath).catch(() => {})
  }, 'remote-dsh: launch record')

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    handler: async (request, response) => {
      const write = (status, payload) => {
        if (response.writableEnded) return
        response.statusCode = status
        response.setHeader('content-type', 'application/json; charset=utf-8')
        response.setHeader('cache-control', 'no-store')
        response.end(JSON.stringify(payload))
      }
      try {
        // DSH 0.3 WebServer authenticates `required` routes before dispatch;
        // older versions rely on Connection's requestRejection here.
        const connection = ctx.connection
        if (connection !== undefined && typeof connection.requestRejection === 'function') {
          const rejection = connection.requestRejection(request)
          if (rejection !== undefined) {
            write(rejection, {
              ok: false,
              error: rejection === 401
                ? 'This browser is not signed in to the local DSH GUI.'
                : 'This page is not allowed to call the DSH API.',
            })
            return
          }
        }
        const pathname = new URL(request.url ?? '/', 'http://dsh.internal').pathname
        const action = pathname.startsWith(`${ROUTE_PREFIX}/`) ? pathname.slice(ROUTE_PREFIX.length + 1) : ''
        const isSessionRead = request.method === 'GET' && action === 'session'
        if (request.method !== 'POST' && !isSessionRead) {
          write(405, { ok: false, error: 'Use POST.' })
          return
        }
        const body = request.method === 'POST' ? await readJson(request) : {}
        switch (action) {
          case 'sessions':
            write(200, { ok: true, ...(await engine.listRemoteSessions(String(body.host ?? ''))) })
            return
          case 'attachSession':
            write(200, { ok: true, ...(await engine.attachRemoteSession(String(body.host ?? ''), Number(body.pid))) })
            return
          case 'killSession':
            write(200, { ok: true, ...(await engine.killRemoteSession(String(body.host ?? ''), Number(body.pid))) })
            return
          case 'detach': {
            if (body.confirm !== true) {
              write(400, { ok: false, error: 'Pass confirm: true to detach this session.' })
              return
            }
            let origin = null
            try {
              origin = ctx.webServer.getOrigin()
            } catch {
              origin = null
            }
            const snap = sessionSnapshot(origin)
            if (snap.persistent) {
              write(409, { ok: false, error: 'This session is already detached.' })
              return
            }
            if (snap.port === '') {
              write(409, { ok: false, error: 'The listener has no port yet; try again in a moment.' })
              return
            }
            const logDirectory = join(harnessHome(), 'remote-dsh', 'logs')
            await mkdir(logDirectory, { recursive: true })
            const logFile = join(logDirectory, `detach-${snap.port}.log`)
            const script = process.argv[1]
            const command = [
              `while kill -0 ${String(process.pid)} 2>/dev/null; do sleep 0.3; done`,
              'n=0',
              `while [ $n -lt 90 ]; do ${shellQuote(process.execPath)} ${shellQuote(script)} --profile ${shellQuote(snap.profile)} --no-open --port ${snap.port} >> ${shellQuote(logFile)} 2>&1 && exit 0; n=$((n+1)); sleep 1; done`,
            ].join('; ')
            const child = nodeSpawn('/bin/sh', ['-c', command], {
              detached: true,
              stdio: 'ignore',
              env: { ...process.env, DSH_REMOTE_DASH_PERSISTENT: '1' },
            })
            child.unref()
            write(200, { ok: true, detaching: true, log: logFile })
            void unlink(runRecordPath).catch(() => {})
            setTimeout(() => {
              process.exit(0)
            }, 1_200)
            return
          }
          case 'hosts':
            write(200, { ok: true, ...(await engine.hosts()) })
            return
          case 'session': {
            let origin = null
            try {
              origin = ctx.webServer.getOrigin()
            } catch {
              origin = null
            }
            write(200, { ok: true, session: sessionSnapshot(origin) })
            return
          }
          case 'check':
            write(200, { ok: true, report: await engine.check(String(body.host ?? '')) })
            return
          case 'connect':
            write(200, {
              ok: true,
              session: await engine.connect(String(body.host ?? ''), {
                ...(Number.isSafeInteger(body.portStart) ? { portStart: Number(body.portStart) } : {}),
              }),
            })
            return
          case 'disconnect':
            write(200, { ok: true, ...(await engine.disconnect(String(body.host ?? ''))) })
            return
          case 'killAll':
            write(200, { ok: true, ...(await engine.killAllSessions(String(body.host ?? ''))) })
            return
          case 'syncInventory':
            write(200, { ok: true, inventory: await engine.syncInventory() })
            return
          case 'syncPull':
            write(200, {
              ok: true,
              ...(await engine.syncPull(String(body.host ?? ''), {
                settings: body.settings === true,
                withoutOptions: body.withoutOptions,
                pullDir: body.pullDir,
              })),
            })
            return
          case 'syncInstall':
            write(200, {
              ok: true,
              ...(await engine.syncInstall(String(body.host ?? ''), {
                dir: body.dir,
                plugins: body.plugins,
                registry: body.registry,
                settings: body.settings,
              })),
            })
            return
          case 'exportSync':
            write(200, {
              ok: true,
              ...(await engine.exportSyncBundle(String(body.dir ?? ''), {
                plugins: body.plugins,
                registry: body.registry,
                settings: body.settings,
              })),
            })
            return
          case 'favorite':
            write(200, { ok: true, ...(await engine.favorite(String(body.host ?? ''), body.favorite !== false)) })
            return
          case 'remember':
            write(200, { ok: true, ...(await engine.remember(String(body.host ?? ''))) })
            return
          case 'forget':
            write(200, { ok: true, ...(await engine.forget(String(body.host ?? ''))) })
            return
          case 'updateRemote':
            write(200, { ok: true, ...(await engine.updateRemote(String(body.host ?? ''))) })
            return
          case 'updateLocal':
            write(200, { ok: true, ...(await engine.updateLocal()) })
            return
          default:
            write(404, { ok: false, error: 'Unknown action.' })
            return
        }
      } catch (error) {
        write(400, { ok: false, error: String(error?.message ?? error) })
      }
    },
  }), 'remote-dsh: /remote-dsh/api routes')

  ctx.effect(() => ctx.tools.register({
    name: 'remote_dsh',
    description: 'Work with the remote computers this machine can reach over SSH, from DeepSeek Harness. Actions: `list` returns the hosts from ~/.ssh/config plus hosts added on the Settings page, with their known DSH versions and session state; `check` probes one host and reports SSH reachability, that host\'s DSH version against this installation, how DSH is installed there (npm, pnpm, Homebrew, or the DeepSeek Harness app), and install hints when it is missing; `connect` runs that check and refuses with "DeepSeek Harness is not installed on <host>" when that machine has no DSH, otherwise starts its DSH Web GUI and returns a ready `http://127.0.0.1:<port>/?token=...` URL to open; `disconnect` stops the tunnel and the remote DSH this plugin started; `favorite` stars or unstars a host, and starred hosts sort first; `syncInventory` reports the profile homebrewed (linked) plugins with their source folders, its registry plugins with versions, and the settings patch, while `exportSync` writes a manifest bundle that references homebrewed plugins by repository and commit and records registry plugins by version (no sources are copied, and credentials never leave the machine), while `syncPull` is the other direction: it reads that host profile, fast-forwards matching local checkouts to the host commits, clones linked plugins that are not here into the pull folder, reports registry version differences, and can merge the host settings patch (keeping this machine entries for plugins listed in `withoutOptions`); `syncInstall` applies that bundle to a host: it clones or fast-resets each git plugin, installs it into that machine Web profile, appends it to the profile bundle list, optionally copies the settings patch with a backup, and reports when a GitHub key is missing; `remember` and `forget` add or remove a host from the Settings list without touching ~/.ssh/config; `killAll` stops every \`dsh --profile web\` session on that machine, including ones this plugin did not start, and clears its launch pid files (the Desktop app host process keeps running); `updateRemote` updates another machine through the route that installed DSH there (npm, pnpm, or Homebrew cask) and refuses for app-bundle installs, whose own updater must run; `updateLocal` installs the latest DSH for this installation (restart dsh afterwards). The returned URL contains the remote launch token: show it to the user, do not send it anywhere else.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'check', 'connect', 'disconnect', 'killAll', 'favorite', 'syncInventory', 'exportSync', 'syncInstall', 'syncPull', 'remember', 'forget', 'updateRemote', 'updateLocal'],
          description: 'Operation to perform.',
        },
        host: {
          type: 'string',
          description: 'SSH destination from this machine, such as an `~/.ssh/config` alias, `user@host`, or `host`. Required for everything except `list` and `updateLocal`.',
        },
        favorite: {
          type: 'boolean',
          description: 'For `favorite`: true to star the host (default), false to unstar it.',
        },
        dir: {
          type: 'string',
          description: 'For `exportSync`: folder that receives the bundle. Defaults to the sync folder this plugin reports.',
        },
        plugins: {
          type: 'array',
          items: { type: 'string' },
          description: 'For `exportSync`: homebrewed plugin names to copy. Omit to copy every homebrewed plugin.',
        },
        registry: {
          type: 'array',
          items: { type: 'string' },
          description: 'For `exportSync`: registry plugin names to record in the manifest. Omit to record every registry plugin.',
        },
        settings: {
          type: 'boolean',
          description: 'For `exportSync`/`syncInstall`/`syncPull`: include, apply, or pull settings/cordis.patch.yml. Defaults to false for `syncPull` and true elsewhere.',
        },
        withoutOptions: {
          type: 'array',
          items: { type: 'string' },
          description: 'Plugin names whose settings entries stay machine-local, in either direction.',
        },
        pullDir: {
          type: 'string',
          description: 'For `syncPull`: folder that receives cloned plugins that are not checked out here yet.',
        },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    presentCall: (args) => ({
      card: 'generic',
      kind: args?.action === 'list' || args?.action === 'check' ? 'read' : 'execute',
      title: args?.action === 'connect'
        ? `Connect to ${String(args?.host ?? 'a remote computer')}`
        : args?.action === 'updateLocal'
          ? 'Update this DSH installation'
          : `Remote DSH: ${String(args?.action ?? '')}`,
    }),
    async execute(args) {
      const action = String(args?.action ?? '')
      if (action === 'list') return { ok: true, ...(await engine.hosts()) }
      if (action === 'updateLocal') return { ok: true, ...(await engine.updateLocal()) }
      const host = String(args?.host ?? '')
      if (action === 'check') return { ok: true, report: await engine.check(host) }
      if (action === 'connect') return { ok: true, session: await engine.connect(host) }
      if (action === 'disconnect') return { ok: true, ...(await engine.disconnect(host)) }
      if (action === 'killAll') return { ok: true, ...(await engine.killAllSessions(host)) }
      if (action === 'syncInventory') return { ok: true, inventory: await engine.syncInventory() }
      if (action === 'syncPull') {
        return {
          ok: true,
          ...(await engine.syncPull(host, {
            settings: args?.settings === true,
            withoutOptions: args?.withoutOptions,
            pullDir: args?.pullDir,
          })),
        }
      }
      if (action === 'syncInstall') {
        return {
          ok: true,
          ...(await engine.syncInstall(String(args?.host ?? ''), {
            dir: args?.dir,
            plugins: args?.plugins,
            registry: args?.registry,
            settings: args?.settings,
          })),
        }
      }
      if (action === 'exportSync') {
        return {
          ok: true,
          ...(await engine.exportSyncBundle(String(args?.dir ?? ''), {
            plugins: args?.plugins,
            registry: args?.registry,
            settings: args?.settings,
          })),
        }
      }
      if (action === 'favorite') {
        return { ok: true, ...(await engine.favorite(host, args?.favorite !== false)) }
      }
      if (action === 'remember') return { ok: true, ...(await engine.remember(host)) }
      if (action === 'forget') return { ok: true, ...(await engine.forget(host)) }
      if (action === 'updateRemote') return { ok: true, ...(await engine.updateRemote(host)) }
      throw new Error(`Unknown action: ${action}`)
    },
  }), 'remote-dsh: agent tool')
}
