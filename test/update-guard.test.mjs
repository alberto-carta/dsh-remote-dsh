import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEngine } from '../index.js'

/**
 * A spawn stand-in that answers like npm and ssh and records argv.
 * @param {{ latest: string, current: string | null }} answers - scripted versions.
 */
function fakeSpawn(answers) {
  const calls = []
  const spawn = (command, args) => {
    calls.push({ command, args: [...args] })
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.exitCode = null
    child.signalCode = null
    child.kill = () => {}
    const joined = args.join(' ')
    process.nextTick(() => {
      if (joined.includes('view @deepseek-ai/dsh')) {
        child.stdout.emit('data', Buffer.from(`${answers.latest}\n`))
      } else if (joined.includes('install -g @deepseek-ai/dsh')) {
        child.stdout.emit('data', Buffer.from('added 1 package\n'))
      } else if (joined.includes('dsh --version')) {
        child.stdout.emit('data', Buffer.from(`${answers.current ?? answers.latest}\n`))
      }
      child.emit('close', 0)
    })
    return child
  }
  return { spawn, calls }
}

/** A fake installation whose manifest reports one version. */
async function fakeInstall(root, version) {
  const install = join(root, 'install')
  await mkdir(install, { recursive: true })
  await writeFile(join(install, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version }))
  return install
}

test('updateLocal never installs a version that is not newer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-update-'))
  try {
    const install = await fakeInstall(root, '0.2.2-rc.5')
    const { spawn, calls } = fakeSpawn({ latest: '0.2.2-rc.5', current: '0.2.2-rc.5' })
    const engine = createEngine({ spawn, home: root, env: { DSH_INSTALL_DIR: install, DSH_HOME: join(root, 'dsh') } })
    const result = await engine.updateLocal()
    assert.equal(result.unchanged, true)
    assert.equal(result.after, '0.2.2-rc.5')
    assert.match(String(result.note), /already has/)
    assert.equal(calls.some((call) => call.args.includes('install')), false)
    await engine.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('updateLocal installs the resolved version, not the latest tag blindly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-update-'))
  try {
    const install = await fakeInstall(root, '0.2.2-rc.3')
    const { spawn, calls } = fakeSpawn({ latest: '0.2.2-rc.6', current: '0.2.2-rc.3' })
    const engine = createEngine({ spawn, home: root, env: { DSH_INSTALL_DIR: install, DSH_HOME: join(root, 'dsh') } })
    const result = await engine.updateLocal()
    const installCall = calls.find((call) => call.args.includes('install'))
    assert.ok(installCall, 'an install ran')
    assert.ok(installCall.args.includes('@deepseek-ai/dsh@0.2.2-rc.6'), installCall.args.join(' '))
    assert.ok(installCall.args.includes('--cache'), 'the install uses the plugin-owned cache')
    assert.equal(result.before, '0.2.2-rc.3')
    await engine.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('updateRemote skips installing when the remote already has the latest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-update-'))
  try {
    const install = await fakeInstall(root, '0.2.2-rc.3')
    const { spawn, calls } = fakeSpawn({ latest: '0.2.2-rc.5', current: '0.2.2-rc.5' })
    const engine = createEngine({ spawn, home: root, env: { DSH_INSTALL_DIR: install, DSH_HOME: join(root, 'dsh') } })
    const result = await engine.updateRemote('macstudio')
    assert.equal(result.unchanged, true)
    assert.equal(result.before, '0.2.2-rc.5')
    assert.match(String(result.note), /already has it/)
    assert.equal(calls.some((call) => call.args.join(' ').includes('install -g @deepseek-ai/dsh')), false)
    await engine.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
