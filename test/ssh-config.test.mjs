/**
 * Tests for lib/ssh-config.js.
 *
 * Run with: node --test test/ssh-config.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { collectSshHosts, parseSshConfig } from '../lib/ssh-config.js'

/**
 * Create a throwaway home directory that is removed when the test ends.
 *
 * @param {import('node:test').TestContext} t - the running test context.
 * @returns {Promise<string>} an absolute temporary directory.
 */
async function makeHome(t) {
  const home = await mkdtemp(join(tmpdir(), 'remote-dsh-ssh-'))
  t.after(async () => {
    await rm(home, { recursive: true, force: true })
  })
  return home
}

/**
 * Write a file under `home`, creating parent directories as needed.
 *
 * @param {string} home - the temporary home directory.
 * @param {string} relativePath - path relative to `home`.
 * @param {string} contents - file text.
 * @returns {Promise<string>} the absolute file path.
 */
async function writeUnder(home, relativePath, contents) {
  const filePath = join(home, relativePath)
  await mkdir(join(filePath, '..'), { recursive: true })
  await writeFile(filePath, contents, 'utf8')
  return filePath
}

test('parses several hosts per line, in order, without duplicates', () => {
  const parsed = parseSshConfig(['Host alpha beta gamma', 'host beta', '  Host delta', ''].join('\n'))
  assert.deepEqual(parsed, { hosts: ['alpha', 'beta', 'gamma', 'delta'], includes: [] })
})

test('skips wildcards, bracket patterns, negations and empty values', () => {
  const parsed = parseSshConfig(
    [
      'Host *',
      'Host web-?',
      'Host [abc]',
      'Host !blocked keeper',
      'Host other* !nope',
      'Host ""',
    ].join('\n'),
  )
  assert.deepEqual(parsed.hosts, ['keeper'])
  assert.deepEqual(parsed.includes, [])
})

test('treats keywords case-insensitively and ignores non-Host keywords', () => {
  const parsed = parseSshConfig(
    [
      'HOST Alpha',
      'host Beta',
      'HostName ignored.example.com',
      'hoSt Gamma',
      'match host *',
      '  User root',
      'ProxyJump bastion',
    ].join('\n'),
  )
  assert.deepEqual(parsed.hosts, ['Alpha', 'Beta', 'Gamma'])
})

test('strips full-line and inline comments, including after values', () => {
  const parsed = parseSshConfig(
    [
      '# Host commented-out',
      'Host alpha # trailing note',
      'Host beta#glued',
      'Host gamma',
      '   # indented comment',
    ].join('\r\n'),
  )
  assert.deepEqual(parsed.hosts, ['alpha', 'beta', 'gamma'])
})

test('keeps a # that sits inside a double-quoted value', () => {
  const parsed = parseSshConfig('Host "quoted # alias" plain # tail')
  assert.deepEqual(parsed.hosts, ['quoted # alias', 'plain'])
})

test('removes double quotes around values', () => {
  const parsed = parseSshConfig(
    ['Host "web one" "webTwo"', 'Include "~/.ssh/conf.d/with space"'].join('\n'),
  )
  assert.deepEqual(parsed.hosts, ['web one', 'webTwo'])
  assert.deepEqual(parsed.includes, ['~/.ssh/conf.d/with space'])
})

test('collects Include values in order and leaves ~ intact', () => {
  const parsed = parseSshConfig(
    [
      'Include ~/.ssh/a.conf',
      'include b.conf',
      'Include c.conf d.conf',
      'Include "~/with space.conf" # comment',
    ].join('\n'),
  )
  assert.deepEqual(parsed.includes, [
    '~/.ssh/a.conf',
    'b.conf',
    'c.conf',
    'd.conf',
    '~/with space.conf',
  ])
  assert.deepEqual(parsed.hosts, [])
})

test('returns empty lists for empty or comment-only text', () => {
  assert.deepEqual(parseSshConfig(''), { hosts: [], includes: [] })
  assert.deepEqual(parseSshConfig('# nothing here\n\n'), { hosts: [], includes: [] })
})

test('collects main-file hosts, then a relative Include, main file first', async (t) => {
  const home = await makeHome(t)
  await writeUnder(home, '.ssh/config', ['Host api', 'Include extra.conf', 'Host db'].join('\n'))
  await writeUnder(home, '.ssh/extra.conf', ['Host db', 'Host cache'].join('\n'))

  const result = await collectSshHosts({ home })
  assert.equal(result.path, join(home, '.ssh', 'config'))
  assert.deepEqual(result.hosts, ['api', 'db', 'cache'])
  assert.equal('error' in result, false)
})

test('resolves ~/ Includes against home and absolute Includes as written', async (t) => {
  const home = await makeHome(t)
  const absolute = await writeUnder(home, 'elsewhere/absolute.conf', 'Host absolute\n')
  await writeUnder(home, '.ssh/config', ['Include ~/.ssh/dotted.conf', `Include ${absolute}`].join('\n'))
  await writeUnder(home, '.ssh/dotted.conf', 'Host tilde\n')

  const result = await collectSshHosts({ home })
  assert.deepEqual(result.hosts, ['tilde', 'absolute'])
})

test('expands a trailing * glob in the last Include segment, in sorted order', async (t) => {
  const home = await makeHome(t)
  await writeUnder(home, '.ssh/config', 'Include conf.d/*\n')
  // Written out of alphabetical order to prove the glob is sorted.
  await writeUnder(home, '.ssh/conf.d/20-beta.conf', 'Host beta\n')
  await writeUnder(home, '.ssh/conf.d/10-alpha.conf', 'Host alpha\n')

  const result = await collectSshHosts({ home })
  assert.deepEqual(result.hosts, ['alpha', 'beta'])
})

test('a trailing * Include only matches the prefix before the star', async (t) => {
  const home = await makeHome(t)
  await writeUnder(home, '.ssh/config', 'Include conf.d/web-*\n')
  await writeUnder(home, '.ssh/conf.d/web-one.conf', 'Host web-one\n')
  await writeUnder(home, '.ssh/conf.d/db-two.conf', 'Host db-two\n')

  const result = await collectSshHosts({ home })
  assert.deepEqual(result.hosts, ['web-one'])
})

test('returns an error for a missing main config instead of throwing', async (t) => {
  const home = await makeHome(t)
  const result = await collectSshHosts({ home })
  assert.equal(result.path, join(home, '.ssh', 'config'))
  assert.deepEqual(result.hosts, [])
  assert.equal(typeof result.error, 'string')
  assert.match(result.error, /ENOENT/)
})

test('ignores includes that cannot be read', async (t) => {
  const home = await makeHome(t)
  await writeUnder(home, '.ssh/config', ['Host main', 'Include missing.conf', 'Include conf.d/*'].join('\n'))

  const result = await collectSshHosts({ home })
  assert.deepEqual(result.hosts, ['main'])
  assert.equal('error' in result, false)
})

test('deduplicates hosts across files keeping first-seen order', async (t) => {
  const home = await makeHome(t)
  await writeUnder(home, '.ssh/config', ['Host one', 'Host shared', 'Include second.conf'].join('\n'))
  await writeUnder(home, '.ssh/second.conf', ['Host shared', 'Host two', 'Host one'].join('\n'))

  const result = await collectSshHosts({ home })
  assert.deepEqual(result.hosts, ['one', 'shared', 'two'])
})

test('include cycles terminate safely', async (t) => {
  const home = await makeHome(t)
  await writeUnder(home, '.ssh/config', ['Host main', 'Include a.conf'].join('\n'))
  await writeUnder(home, '.ssh/a.conf', ['Host a', 'Include config', 'Include b.conf'].join('\n'))
  await writeUnder(home, '.ssh/b.conf', ['Host b', 'Include a.conf'].join('\n'))

  const result = await collectSshHosts({ home })
  assert.deepEqual(result.hosts, ['main', 'a', 'b'])
})

test('a self-include terminates safely', async (t) => {
  const home = await makeHome(t)
  await writeUnder(home, '.ssh/config', ['Host self', 'Include config'].join('\n'))

  const result = await collectSshHosts({ home })
  assert.deepEqual(result.hosts, ['self'])
})

test('maxDepth bounds recursive Includes', async (t) => {
  const home = await makeHome(t)
  await writeUnder(home, '.ssh/config', ['Host main', 'Include 1.conf'].join('\n'))
  await writeUnder(home, '.ssh/1.conf', ['Host one', 'Include 2.conf'].join('\n'))
  await writeUnder(home, '.ssh/2.conf', ['Host two', 'Include 3.conf'].join('\n'))
  await writeUnder(home, '.ssh/3.conf', ['Host three', 'Include 4.conf'].join('\n'))
  await writeUnder(home, '.ssh/4.conf', 'Host four\n')

  const bounded = await collectSshHosts({ home, maxDepth: 2 })
  assert.deepEqual(bounded.hosts, ['main', 'one', 'two'])

  const deep = await collectSshHosts({ home, maxDepth: 4 })
  assert.deepEqual(deep.hosts, ['main', 'one', 'two', 'three', 'four'])
})

test('a custom path is honoured while relative Includes still resolve under home/.ssh', async (t) => {
  const home = await makeHome(t)
  await writeUnder(home, 'custom/config', ['Host custom', 'Include extra.conf'].join('\n'))
  await writeUnder(home, '.ssh/extra.conf', 'Host extra\n')

  const result = await collectSshHosts({ home, path: join(home, 'custom/config') })
  assert.equal(result.path, join(home, 'custom/config'))
  assert.deepEqual(result.hosts, ['custom', 'extra'])
})
