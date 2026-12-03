import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { DSH_PROCESS_PATTERN, classifyInstallation, createEngine, parseRunRecords, sessionSnapshot } from '../index.js'

/** A spawn stand-in that answers ssh/npm calls from a scripted responder. */
function fakeSpawn(responder) {
  const calls = []
  const spawn = (command, args) => {
    const joined = args.join(' ')
    calls.push({ command, args: [...args], joined })
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.exitCode = null
    child.signalCode = null
    child.kill = () => {}
    process.nextTick(() => {
      const answer = responder(joined) ?? { code: 0, stdout: '' }
      if (answer.stdout) child.stdout.emit('data', Buffer.from(answer.stdout))
      if (answer.stderr) child.stderr.emit('data', Buffer.from(answer.stderr))
      child.emit('close', answer.code ?? 0)
    })
    return child
  }
  return { spawn, calls }
}

test('classifyInstallation recognises every install route', () => {
  const app = classifyInstallation({
    real: '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
    brew: '/opt/homebrew/bin/brew',
  })
  assert.equal(app.channel, 'app')
  assert.equal(app.installed, true)
  assert.equal(app.tools.brew, true)

  const brew = classifyInstallation({
    real: '/opt/homebrew/Caskroom/deepseek-harness/0.2.2/dsh',
    cask: 'deepseek-harness',
    brew: '/opt/homebrew/bin/brew',
  })
  assert.equal(brew.channel, 'brew')
  assert.equal(brew.cask, 'deepseek-harness')

  const npm = classifyInstallation({
    real: '/home/user/.nvm/versions/node/v22/lib/node_modules/@deepseek-ai/dsh/lib/bin.js',
    npm: '/home/user/.nvm/versions/node/v22/bin/npm',
  })
  assert.equal(npm.channel, 'npm')

  const pnpm = classifyInstallation({
    real: '/home/user/.local/share/pnpm/global/node_modules/@deepseek-ai/dsh/lib/bin.js',
    pnpm: '/home/user/.local/share/pnpm/pnpm',
  })
  assert.equal(pnpm.channel, 'pnpm')

  const unknown = classifyInstallation({ real: '/usr/local/bin/dsh' })
  assert.equal(unknown.channel, 'unknown')

  const missing = classifyInstallation({ npm: '/usr/bin/npm' })
  assert.equal(missing.installed, false)
  assert.equal(missing.channel, 'missing')
  assert.equal(missing.tools.npm, true)
})

test('connect refuses a host without DSH and never installs anything', async () => {
  const located = 'dsh=\nreal=\nnpm=/usr/bin/npm\npnpm=\nbrew=\ncask=\n'
  const { spawn, calls } = fakeSpawn((joined) => {
    if (joined.includes('command -v dsh')) return { code: 0, stdout: located }
    if (joined.includes('dsh --version')) return { code: 127, stderr: 'bash: dsh: command not found\n' }
    return { code: 0, stdout: '' }
  })
  const engine = createEngine({ spawn, env: {} })
  const report = await engine.check('newserver')
  assert.equal(report.remoteInstalled, false)
  assert.equal(report.channel, 'missing')
  assert.ok(report.installHints.some((hint) => hint.includes('npm install -g')), report.installHints.join(' | '))

  await assert.rejects(engine.connect('newserver'), /DeepSeek Harness is not installed on newserver/)
  const installs = calls.filter((call) => /install -g|add -g|brew upgrade/.test(call.joined))
  assert.deepEqual(installs, [], 'no installation is attempted')
  await engine.dispose()
})

test('killAllSessions reports the stopped count and forgets local sessions', async () => {
  const { spawn } = fakeSpawn((joined) => {
    if (joined.includes('killed=')) return { code: 0, stdout: 'PID 11\nPID 22\nkilled=2\n' }
    if (joined.includes('dsh --version')) return { code: 0, stdout: '0.2.2-rc.5\n' }
    if (joined.includes('command -v dsh')) return { code: 0, stdout: 'dsh=/usr/local/bin/dsh\nreal=/usr/local/bin/dsh\n' }
    return { code: 0, stdout: '' }
  })
  const engine = createEngine({ spawn, env: {} })
  const result = await engine.killAllSessions('macstudio')
  assert.equal(result.killed, 2)
  assert.deepEqual(result.pids, [11, 22])
  assert.deepEqual(engine.sessions(), [])
  await engine.dispose()
})

test('sessionSnapshot reports SSH launches and persistent transports', () => {
  const ssh = sessionSnapshot('http://127.0.0.1:3080', { SSH_TTY: '/dev/pts/3', DSH_PROFILE: 'web' })
  assert.equal(ssh.launchedThroughSsh, true)
  assert.equal(ssh.persistent, false)
  assert.equal(ssh.port, '3080')
  assert.match(ssh.detachCommand, /tmux new -d -s dsh-web 'dsh --profile web --no-open --port 3080'/)
  const local = sessionSnapshot(null, {})
  assert.equal(local.launchedThroughSsh, false)
  const tmux = sessionSnapshot('http://127.0.0.1:3180', { SSH_CONNECTION: '1 2 3 4', TMUX: '/tmp/tmux-1/default,1,0', DSH_PROFILE: 'web' })
  assert.equal(tmux.persistent, true)
  assert.equal(tmux.tmux, true)
  assert.match(tmux.detachCommand, /--port 3180/)
  const systemd = sessionSnapshot('http://127.0.0.1:3080', { INVOCATION_ID: 'abc' })
  assert.equal(systemd.persistent, true)
  assert.equal(systemd.systemd, true)
})

test('launch records parse one-line JSON and ignore foreign lines', () => {
  const records = parseRunRecords([
    JSON.stringify({ pid: 4123, port: 3080, url: 'http://127.0.0.1:3080/?token=secret', persistent: false }),
    'garbage',
    JSON.stringify({ pid: 0, port: 3180 }),
  ].join('\n'))
  assert.equal(records.length, 1)
  assert.equal(records[0].pid, 4123)
  assert.equal(records[0].port, 3080)
})

test('the process pattern is a valid pgrep argument', () => {
  assert.equal(DSH_PROCESS_PATTERN.startsWith('-'), false)
  assert.match(DSH_PROCESS_PATTERN, /\[d\]sh/)
})

test('the detach marker makes a session persistent', () => {
  const snapshot = sessionSnapshot('http://127.0.0.1:3080', {
    SSH_CONNECTION: '1 2 3 4',
    DSH_REMOTE_DASH_PERSISTENT: '1',
  })
  assert.equal(snapshot.launchedThroughSsh, true)
  assert.equal(snapshot.persistent, true)
})
