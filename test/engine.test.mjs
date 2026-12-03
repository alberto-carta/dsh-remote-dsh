import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  compareVersions,
  createEngine,
  isSafeHost,
  parseAnnouncedUrl,
  shellQuote,
  tail,
} from '../index.js'

test('compareVersions orders releases and prereleases', () => {
  assert.equal(compareVersions('0.2.2', '0.2.2'), 0)
  assert.equal(compareVersions('0.2.2-rc.3', '0.2.2-rc.5'), -1)
  assert.equal(compareVersions('0.2.2-rc.5', '0.2.2'), -1)
  assert.equal(compareVersions('0.2.10', '0.2.9'), 1)
  assert.equal(compareVersions('1.0.0', '0.99.99'), 1)
  assert.equal(compareVersions('0.2.2-rc.10', '0.2.2-rc.9'), 1)
})

test('parseAnnouncedUrl reads the assigned port and launch token', () => {
  const line = 'some warning\ndsh web: http://127.0.0.1:62545/?token=_aq2_kDcm\n'
  assert.deepEqual(parseAnnouncedUrl(line), {
    port: 62545,
    token: '_aq2_kDcm',
    url: 'http://127.0.0.1:62545/?token=_aq2_kDcm',
  })
  assert.equal(parseAnnouncedUrl('dsh web: http://127.0.0.1:62545/'), null)
  assert.equal(parseAnnouncedUrl('dsh web: not-a-url'), null)
  assert.equal(parseAnnouncedUrl('nothing here'), null)
})

test('isSafeHost accepts SSH destinations and rejects command syntax', () => {
  for (const host of ['macstudio', 'user@host', 'host.example.com', 'host:2222', 'a_b-c']) {
    assert.equal(isSafeHost(host), true, host)
  }
  for (const host of ['', ' lead', 'a b', 'a;b', 'a$(b)', 'a`b`', '-oProxyCommand=x', 'a\nb', 'a|b', realObject()]) {
    assert.equal(isSafeHost(host), false, String(host))
  }
})

/** A non-string value, kept out of the literal list above. */
function realObject() {
  return { host: 'macstudio' }
}

test('shellQuote keeps a value literal for a POSIX shell', () => {
  assert.equal(shellQuote('plain'), "'plain'")
  assert.equal(shellQuote("it's"), "'it'\\''s'")
  assert.equal(shellQuote('$(rm -rf /)'), "'$(rm -rf /)'")
})

test('tail keeps the newest characters', () => {
  assert.equal(tail('abcdef', 3), '…def')
  assert.equal(tail('abc', 10), 'abc')
})

test('hosts merges ssh config aliases with page-added hosts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-engine-'))
  try {
    const home = join(root, 'home')
    const dshHome = join(root, 'dsh')
    const install = join(root, 'install')
    await mkdir(join(home, '.ssh'), { recursive: true })
    await mkdir(join(dshHome, 'remote-dsh'), { recursive: true })
    await mkdir(install, { recursive: true })
    await writeFile(join(home, '.ssh', 'config'), [
      'Host alpha beta',
      '  User me',
      'Host *.example',
      'Host gamma',
      '',
    ].join('\n'))
    await writeFile(join(dshHome, 'remote-dsh', 'hosts.json'), JSON.stringify({ hosts: ['delta', 'alpha', 'bad host'] }))
    await writeFile(join(install, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.2-rc.3' }))

    const engine = createEngine({ home, env: { DSH_INSTALL_DIR: install, DSH_HOME: dshHome } })
    const result = await engine.hosts()
    assert.deepEqual(result.hosts.map((row) => row.host), ['alpha', 'beta', 'gamma', 'delta'])
    // A broken entry in the file is dropped instead of reaching the list.
    assert.deepEqual(result.saved, ['delta', 'alpha'])
    assert.equal(result.hosts.find((row) => row.host === 'alpha')?.source, 'ssh-config')
    assert.equal(result.hosts.find((row) => row.host === 'delta')?.source, 'saved')
    assert.equal(result.hosts.find((row) => row.host === 'alpha')?.localVersion, '0.2.2-rc.3')
    assert.equal(result.hosts.find((row) => row.host === 'alpha')?.state, 'idle')
    assert.equal(result.sshConfig.path, join(home, '.ssh', 'config'))

    await engine.remember('epsilon')
    const afterRemember = await engine.hosts()
    assert.ok(afterRemember.hosts.some((row) => row.host === 'epsilon'))
    assert.equal(afterRemember.hosts.find((row) => row.host === 'epsilon')?.source, 'saved')

    await engine.forget('delta')
    const afterForget = await engine.hosts()
    assert.equal(afterForget.hosts.some((row) => row.host === 'delta'), false)
    const persisted = JSON.parse(await readFile(join(dshHome, 'remote-dsh', 'hosts.json'), 'utf8'))
    assert.deepEqual(persisted.hosts, ['alpha', 'epsilon'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('hosts reports an unreadable ssh config without throwing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-engine-'))
  try {
    const engine = createEngine({ home: join(root, 'home'), env: { DSH_HOME: join(root, 'dsh') } })
    const result = await engine.hosts()
    assert.deepEqual(result.hosts, [])
    assert.match(String(result.sshConfig.error), /config/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('host validation rejects a destination that could become a command', async () => {
  const engine = createEngine({ env: {} })
  await assert.rejects(engine.check('host; rm -rf ~'), /SSH host name/)
  await assert.rejects(engine.connect('-oProxyCommand=evil'), /SSH host name/)
  await assert.rejects(engine.remember('a b'), /SSH host name/)
})

test('favorites persist across engine instances and mark rows', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-fav-'))
  try {
    const home = join(root, 'home')
    const dshHome = join(root, 'dsh')
    await mkdir(join(home, '.ssh'), { recursive: true })
    await mkdir(join(dshHome, 'remote-dsh'), { recursive: true })
    await writeFile(join(home, '.ssh', 'config'), 'Host alpha\nHost beta\n')
    const env = { DSH_HOME: dshHome }
    const first = createEngine({ home, env })
    const before = await first.hosts()
    assert.deepEqual(before.favorites, [])
    assert.equal(before.hosts.every((row) => row.favorite === false), true)

    await first.favorite('beta')
    const starred = await first.hosts()
    assert.deepEqual(starred.favorites, ['beta'])
    assert.equal(starred.hosts.find((row) => row.host === 'beta')?.favorite, true)
    assert.equal(starred.hosts.find((row) => row.host === 'alpha')?.favorite, false)

    const second = createEngine({ home, env })
    assert.deepEqual((await second.hosts()).favorites, ['beta'])
    await second.favorite('beta', false)
    assert.deepEqual((await second.hosts()).favorites, [])

    await first.favorite('alpha')
    await first.forget('alpha')
    assert.deepEqual((await first.hosts()).favorites, [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
