import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEngine } from '../index.js'

/**
 * A spawn stand-in that answers ssh calls from a scripted responder and keeps
 * stdin payloads so the settings upload can be asserted.
 */
function fakeSpawn(responder) {
  const calls = []
  const inputs = []
  const spawn = (command, args) => {
    const joined = args.join(' ')
    calls.push({ command, joined })
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.exitCode = null
    child.signalCode = null
    child.kill = () => {}
    child.stdin = new EventEmitter()
    child.stdin.end = (data) => {
      inputs.push(String(data ?? ''))
    }
    process.nextTick(async () => {
      const answer = (await responder(joined)) ?? { code: 0, stdout: '' }
      if (answer.stdout) child.stdout.emit('data', Buffer.from(answer.stdout))
      if (answer.stderr) child.stderr.emit('data', Buffer.from(answer.stderr))
      child.emit('close', answer.code ?? 0)
    })
    return child
  }
  return { spawn, calls, inputs }
}

/** A bundle directory with one git plugin, one registry plugin and settings. */
async function makeBundle(root, { withSettings = true } = {}) {
  const dir = join(root, 'bundle')
  await mkdir(join(dir, 'settings'), { recursive: true })
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({
    generatedAt: '2026-01-01T00:00:00.000Z',
    dshVersion: '0.2.2-rc.5',
    homebrewed: [
      {
        name: '@local/alpha',
        kind: 'git',
        repo: 'git@github.com:alberto-carta/alpha.git',
        commit: 'abc1234def5678',
        branch: 'main',
        dirty: false,
      },
    ],
    web: [{ name: 'web-plugin', version: '1.2.3' }],
    selected: { homebrewed: ['@local/alpha'], registry: ['web-plugin'], settings: withSettings },
    settings: [],
  }))
  if (withSettings) {
    await writeFile(join(dir, 'settings', 'cordis.patch.yml'), '- id: theme\n  name: theme\n')
  }
  return dir
}

/** Shared ssh answers for a reachable host with DSH and git. */
function baseResponder(overrides = () => undefined) {
  return (joined) => {
    const override = overrides(joined)
    if (override !== undefined) return override
    if (joined.includes('dsh --version')) return { code: 0, stdout: '0.2.2-rc.5\n' }
    if (joined.includes('git --version')) return { code: 0, stdout: 'git version 2.43.0\n' }
    if (joined.includes('profiles/web')) return { code: 0, stdout: '/home/u/.dsh/profiles/web' }
    if (joined.includes('printf "%s" "$HOME"')) return { code: 0, stdout: '/home/u' }
    return { code: 0, stdout: '' }
  }
}

test('syncInstall clones git plugins, installs them and updates the bundle list', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-install-'))
  try {
    const dir = await makeBundle(root)
    const { spawn, calls, inputs } = fakeSpawn(baseResponder())
    const engine = createEngine({ spawn, env: {} })
    const result = await engine.syncInstall('macstudio', { dir })

    assert.equal(result.host, 'macstudio')
    assert.equal(result.settingsApplied, true)
    assert.equal(result.restartRequired, true)
    assert.deepEqual(result.bundlesUpdated, ['@local/alpha', 'web-plugin'])
    const alpha = result.installed.find((entry) => entry.name === '@local/alpha')
    assert.equal(alpha?.ok, true)
    assert.equal(alpha?.commit, 'abc1234def5678')
    const registry = result.installed.find((entry) => entry.name === 'web-plugin')
    assert.equal(registry?.ok, true)
    const joined = calls.map((call) => call.joined).join('\n')
    assert.ok(joined.includes("git@github.com:alberto-carta/alpha.git"), 'clone uses the recorded remote')
    assert.match(joined, /dsh plugin --profile web add '\/home\/u\/\.dsh\/remote-dsh\/repos\/local__alpha'/)
    assert.match(joined, /dsh plugin --profile web add 'web-plugin@1\.2\.3'/)
    assert.match(joined, /perl -e/)
    assert.ok(inputs.some((input) => input.includes('id: theme')), 'settings patch uploaded')
    await engine.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('syncInstall flags a missing GitHub key instead of failing obscurely', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-install-'))
  try {
    const dir = await makeBundle(root, { withSettings: false })
    const { spawn } = fakeSpawn(baseResponder((joined) => {
      if (joined.includes('git clone')) {
        return {
          code: 128,
          stderr: 'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n',
        }
      }
      return undefined
    }))
    const engine = createEngine({ spawn, env: {} })
    const result = await engine.syncInstall('macstudio', { dir, settings: false })
    const alpha = result.installed.find((entry) => entry.name === '@local/alpha')
    assert.equal(alpha?.ok, false)
    assert.equal(alpha?.authFailed, true)
    const flag = result.installed.find((entry) => entry.name === 'github-auth')
    assert.equal(flag?.authFailed, true)
    assert.match(String(flag?.error), /GitHub key is not present on macstudio/)
    assert.deepEqual(result.bundlesUpdated, ['web-plugin'], 'the registry plugin still installs')
    await engine.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('syncInstall refuses a host without DSH or git', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-install-'))
  try {
    const dir = await makeBundle(root)
    const noDsh = fakeSpawn((joined) => (joined.includes('dsh --version')
      ? { code: 127, stderr: 'bash: dsh: command not found\n' }
      : { code: 0, stdout: '' }))
    const first = createEngine({ spawn: noDsh.spawn, env: {} })
    await assert.rejects(first.syncInstall('newhost', { dir }), /DeepSeek Harness is not installed on newhost/)
    await first.dispose()

    const noGit = fakeSpawn(baseResponder((joined) => (joined.includes('git --version')
      ? { code: 127, stderr: 'git: command not found\n' }
      : undefined)))
    const second = createEngine({ spawn: noGit.spawn, env: {} })
    await assert.rejects(second.syncInstall('macstudio', { dir }), /git is not available on macstudio/)
    await second.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('syncInstall skips plugins that are already installed at the exported commit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-install-'))
  try {
    const dir = await makeBundle(root, { withSettings: true })
    const target = '/home/u/.dsh/remote-dsh/repos/local__alpha'
    const commit = 'abc1234def5678'
    const localHash = createHash('sha256')
      .update(await readFile(join(dir, 'settings', 'cordis.patch.yml')))
      .digest('hex')
    const { spawn, calls } = fakeSpawn(async (joined) => {
      if (joined.includes('dsh --version')) return { code: 0, stdout: '0.2.2-rc.5\n' }
      if (joined.includes('git --version')) return { code: 0, stdout: 'git version 2.43.0\n' }
      if (joined.includes('printf "%s" "$HOME"')) return { code: 0, stdout: '/home/u' }
      if (joined.includes('cat ') && joined.includes('package.json')) {
        return {
          code: 0,
          stdout: JSON.stringify({
            dependencies: { '@local/alpha': `link:${target}`, 'web-plugin': '1.2.3' },
            dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@local/alpha'] } },
          }),
        }
      }
      if (joined.includes('cat ') && joined.includes('cordis.patch.yml')) {
        return { code: 0, stdout: await readFile(join(dir, 'settings', 'cordis.patch.yml'), 'utf8') }
      }
      if (joined.includes('for t in')) return { code: 0, stdout: `${commit}\t0\t${target}\n` }
      if (joined.includes('shasum -a 256')) return { code: 0, stdout: `${localHash}\n` }
      if (joined.includes('profiles/web')) return { code: 0, stdout: '/home/u/.dsh/profiles/web' }
      return { code: 0, stdout: '' }
    })
    const engine = createEngine({ spawn, env: {} })
    const result = await engine.syncInstall('macstudio', { dir })
    assert.equal(result.restartRequired, false)
    assert.deepEqual(result.bundlesUpdated, [])
    assert.equal(result.installed.find((entry) => entry.name === '@local/alpha')?.unchanged, true)
    assert.equal(result.installed.some((entry) => entry.kind === 'settings' && entry.unchanged === true), true)
    const joined = calls.map((call) => call.joined).join('\n')
    assert.equal(joined.includes('git clone'), false, 'no clone when the commit is already there')
    assert.equal(joined.includes('dsh plugin --profile web add'), false, 'no reinstall when already installed')
    await engine.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
