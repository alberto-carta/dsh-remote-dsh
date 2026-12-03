/**
 * remote-dsh — SSH config host discovery.
 *
 * This module turns OpenSSH client configuration into the list of literal host
 * aliases a user may want to connect to. It is deliberately dependency-free and
 * read-only: it never invokes `ssh` and never writes to disk.
 *
 * The parser is line based, like OpenSSH's own `ssh_config(5)` reader:
 *
 *   - A line is `<keyword> <arguments...>`; the keyword is case-insensitive.
 *   - `Host` may name several aliases per line, and every alias is collected.
 *   - `Include` values are collected verbatim (a leading `~` is preserved); the
 *     caller decides where they point.
 *   - `HostName`, `User`, `ProxyJump`, `Match`, ... are ignored: only `Host`
 *     lines contribute host names and only `Include` lines contribute includes.
 *   - A `#` outside double quotes starts a comment that runs to end of line.
 *     Double-quoted values may contain `#` and whitespace; the quotes are
 *     removed when the value is reported.
 *
 * Pattern aliases are not connectable destinations, so they are dropped:
 * wildcards (`*`, `?`), bracket expressions (`[abc]`), and negations (`!name`).
 * The same rule is what makes `Host *` and `Match` blocks harmless here.
 */

import { readFile, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

/** Default recursion limit for nested `Include` files. */
const DEFAULT_MAX_DEPTH = 4

/** Matches a `Host` alias that is a pattern rather than a literal destination. */
const HOST_PATTERN = /[*?[]/

/**
 * @typedef {object} ParsedSshConfig
 * @property {string[]} hosts - literal `Host` aliases, in file order, no
 *   duplicates and no pattern or negation entries.
 * @property {string[]} includes - raw `Include` values in file order, with `~`
 *   left intact and quotes removed.
 */

/**
 * Replace the text before the first comment marker with nothing.
 *
 * A `#` inside a double-quoted value is data, not a comment. A backslash inside
 * a quoted value escapes the next character so that `\"` does not close the
 * quote.
 *
 * @param {string} line - one physical line of an SSH config file.
 * @returns {string} the line with any trailing comment removed.
 */
function stripComment(line) {
  let quoted = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (char === '\\' && quoted) {
      index += 1
    } else if (char === '"') {
      quoted = !quoted
    } else if (char === '#' && !quoted) {
      return line.slice(0, index)
    }
  }
  return line
}

/**
 * Split a config line into words the way OpenSSH does: on whitespace outside
 * double quotes, with backslash escapes inside quotes.
 *
 * An empty quoted value still produces one (empty) word so callers can decide
 * to ignore it.
 *
 * @param {string} text - the line after comment removal.
 * @returns {string[]} the unquoted words.
 */
function splitWords(text) {
  /** @type {string[]} */
  const words = []
  let word = ''
  let started = false
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '\\' && quoted && index + 1 < text.length) {
      word += text[index + 1]
      started = true
      index += 1
    } else if (char === '"') {
      quoted = !quoted
      started = true
    } else if (/\s/.test(char) && !quoted) {
      if (started) {
        words.push(word)
        word = ''
        started = false
      }
    } else {
      word += char
      started = true
    }
  }
  if (started) words.push(word)
  return words
}

/**
 * Decide whether a `Host` argument is a literal destination worth offering.
 *
 * @param {string} value - one unquoted `Host` argument.
 * @returns {boolean} `true` for a literal host name or alias.
 */
function isLiteralHost(value) {
  if (value === '') return false
  if (value.startsWith('!')) return false
  return !HOST_PATTERN.test(value)
}

/**
 * Parse the text of one SSH config file.
 *
 * Only top-level keyword lines matter; there is no block state to track because
 * `Match`/`HostName`/`User` lines are simply not `Host` or `Include` lines.
 * `Host` arguments are collected from every `Host` line, including ones that
 * follow a `Match` block (in `ssh_config(5)` a `Host` line starts a new block).
 *
 * @param {string} text - the file contents.
 * @returns {ParsedSshConfig} literal hosts and raw includes, in file order.
 */
export function parseSshConfig(text) {
  /** @type {string[]} */
  const hosts = []
  /** @type {string[]} */
  const includes = []
  /** @type {Set<string>} */
  const seenHosts = new Set()
  const source = typeof text === 'string' ? text : String(text ?? '')

  for (const rawLine of source.split(/\r?\n/)) {
    const line = stripComment(rawLine).trim()
    if (line === '') continue
    const words = splitWords(line)
    if (words.length === 0) continue
    const keyword = words[0].toLowerCase()

    if (keyword === 'host') {
      for (const value of words.slice(1)) {
        if (!isLiteralHost(value) || seenHosts.has(value)) continue
        seenHosts.add(value)
        hosts.push(value)
      }
    } else if (keyword === 'include') {
      for (const value of words.slice(1)) {
        if (value !== '') includes.push(value)
      }
    }
  }

  return { hosts, includes }
}

/**
 * Resolve a single `Include` value to concrete file paths.
 *
 * Rules (matching `ssh_config(5)` where it is unambiguous for this bundle):
 *   - `~/...` (and bare `~`) is expanded against `home`, which defaults to the
 *     real home directory but may be overridden by the caller for testing.
 *   - Absolute values stay absolute.
 *   - Other relative values are relative to `<home>/.ssh`, the directory
 *     OpenSSH resolves relative includes against, not the including file.
 *   - A trailing `*` in the last path segment is a glob: the directory is read
 *     and every entry whose name starts with the prefix before `*` is returned,
 *     sorted for a deterministic order. Other glob forms are treated literally.
 *
 * Unreadable directories yield an empty list; an unreadable file is reported by
 * the caller as a failed include and ignored there.
 *
 * @param {string} entry - one raw `Include` value.
 * @param {string} home - the home directory used for `~` and relative includes.
 * @returns {Promise<string[]>} existing-or-not candidate paths, in order.
 */
async function resolveInclude(entry, home) {
  if (entry === '') return []
  let expanded = entry
  if (expanded === '~') {
    expanded = home
  } else if (expanded.startsWith('~/')) {
    expanded = join(home, expanded.slice(2))
  }

  const directory = isAbsolute(expanded) ? dirname(expanded) : join(home, '.ssh', dirname(expanded))
  const name = basename(expanded)
  if (!name.endsWith('*')) return [join(directory, name)]

  const prefix = name.slice(0, -1)
  try {
    const entries = await readdir(directory)
    return entries
      .filter((child) => child.startsWith(prefix))
      .sort()
      .map((child) => join(directory, child))
  } catch {
    return []
  }
}

/**
 * Render any thrown value as a readable string.
 *
 * @param {unknown} error - the caught value.
 * @returns {string} a message suitable for the `error` field.
 */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * @typedef {object} CollectedSshHosts
 * @property {string} path - the main config path that was asked for.
 * @property {string[]} hosts - literal host aliases, deduplicated across all
 *   files, keeping the first-seen order (main file first).
 * @property {string} [error] - present only when the main config could not be
 *   read; includes that fail are silently skipped.
 */

/**
 * Read an SSH config file and everything it includes, collecting host aliases.
 *
 * The main file's hosts always come first, then each include is followed in the
 * order it appears (depth first). A file already visited is skipped, so include
 * cycles and diamond includes terminate safely, and recursion stops after
 * `maxDepth` levels of includes regardless.
 *
 * A missing or unreadable main file never throws: the result carries `error`
 * and an empty host list. Unreadable includes are ignored.
 *
 * @param {object} [options] - discovery options.
 * @param {string} [options.home=homedir()] - home directory used for the default
 *   config path, for `~` includes, and for relative includes.
 * @param {string} [options.path=join(home, '.ssh', 'config')] - main config path.
 * @param {number} [options.maxDepth=4] - maximum number of include levels.
 * @returns {Promise<CollectedSshHosts>} the collected hosts and any main error.
 */
export async function collectSshHosts({
  home = homedir(),
  path: configPath = join(home, '.ssh', 'config'),
  maxDepth = DEFAULT_MAX_DEPTH,
} = {}) {
  const mainPath = String(configPath)
  const depthLimit = Number.isFinite(maxDepth) ? Math.max(0, Math.floor(maxDepth)) : 0
  /** @type {string[]} */
  const hosts = []
  /** @type {Set<string>} */
  const seenHosts = new Set()
  /** @type {Set<string>} */
  const seenFiles = new Set()

  /**
   * Visit one config file, collecting hosts and following its includes.
   *
   * @param {string} filePath - candidate file path.
   * @param {number} depth - how many includes deep this file is (main is 0).
   * @returns {Promise<void>} resolves after the subtree is visited.
   */
  const visit = async (filePath, depth) => {
    const key = resolve(filePath)
    if (seenFiles.has(key)) return
    seenFiles.add(key)

    const parsed = parseSshConfig(await readFile(filePath, 'utf8'))
    for (const host of parsed.hosts) {
      if (seenHosts.has(host)) continue
      seenHosts.add(host)
      hosts.push(host)
    }
    if (depth >= depthLimit) return

    for (const entry of parsed.includes) {
      let targets = []
      try {
        targets = await resolveInclude(entry, home)
      } catch {
        continue
      }
      for (const target of targets) {
        try {
          await visit(target, depth + 1)
        } catch {
          // A broken or unreadable Include is not an error for the whole scan.
        }
      }
    }
  }

  try {
    await visit(mainPath, 0)
    return { path: mainPath, hosts }
  } catch (error) {
    return { path: mainPath, hosts, error: errorMessage(error) }
  }
}
