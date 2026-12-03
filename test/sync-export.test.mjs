import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEngine } from '../index.js'

/** Git identity for temp repositories. */
const GIT = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']

/** Create a git-backed plugin directory with an origin. */
async function makeGitPlugin(root, name) {
  const dir = join(root, 'plugins', name)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'index.js'), 'export function apply() {}\n')
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: `@local/${name}`, version: '1.0.0' }))
  execFileSync('git', ['-C', dir, 'init', '-b', 'main'], { stdio: 'ignore' })
  execFileSync('git', ['-C', dir, ...GIT, 'add', '-A'], { stdio: 'ignore' })
  execFileSync('git', ['-C', dir, ...GIT, 'commit', '-m', 'initial'], { stdio: 'ignore' })
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', `git@github.com:alberto-carta/${name}.git`], { stdio: 'ignore' })
  return { dir, commit: execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() }
}

/** Create a plain (non-git) plugin directory. */
async function makeLocalPlugin(root, name) {
  const dir = join(root, 'plugins', name)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'index.js'), 'export function apply() {}\n')
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: `@local/${name}`, version: '0.1.0' }))
  return dir
}

test('syncInventory classifies git, local and registry plugins', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-sync-'))
  try {
    const home = join(root, 'home')
    const profile = join(home, '.dsh', 'profiles', 'web')
    const gitPlugin = await makeGitPlugin(root, 'alpha')
    const localPlugin = await makeLocalPlugin(root, 'beta')
    await mkdir(join(profile, 'node_modules', 'web-plugin'), { recursive: true })
    await writeFile(join(profile, 'node_modules', 'web-plugin', 'package.json'), JSON.stringify({ name: 'web-plugin', version: '0.9.1' }))
    await writeFile(join(profile, 'package.json'), JSON.stringify({
      dsh: { profile: { bundles: ['@local/alpha', '@local/beta', 'web-plugin'] } },
      dependencies: {
        '@local/alpha': `link:${gitPlugin.dir}`,
        '@local/beta': `link:${localPlugin}`,
        'web-plugin': '^0.9.0',
      },
    }))
    await writeFile(join(profile, 'cordis.patch.yml'), '- id: x\n')

    const engine = createEngine({ home, env: { DSH_PROFILE_DIR: profile, DSH_HOME: join(home, '.dsh') } })
    const inventory = await engine.syncInventory()
    const alpha = inventory.homebrewed.find((plugin) => plugin.name === '@local/alpha')
    assert.equal(alpha?.kind, 'git')
    assert.equal(alpha?.repo, 'git@github.com:alberto-carta/alpha.git')
    assert.equal(alpha?.commit, gitPlugin.commit)
    assert.equal(alpha?.branch, 'main')
    assert.equal(alpha?.dirty, false)
    const beta = inventory.homebrewed.find((plugin) => plugin.name === '@local/beta')
    assert.equal(beta?.kind, 'local')
    assert.equal(beta?.repo, null)
    assert.equal(inventory.web[0]?.name, 'web-plugin')
    assert.equal(inventory.web[0]?.version, '0.9.1')
    await engine.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('syncInventory flags an uncommitted working tree', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-sync-'))
  try {
    const home = join(root, 'home')
    const profile = join(home, '.dsh', 'profiles', 'web')
    const gitPlugin = await makeGitPlugin(root, 'alpha')
    await mkdir(profile, { recursive: true })
    await writeFile(join(profile, 'package.json'), JSON.stringify({
      dependencies: { '@local/alpha': `link:${gitPlugin.dir}` },
    }))
    await writeFile(join(gitPlugin.dir, 'index.js'), 'export function apply() { /* edited */ }\n')
    const engine = createEngine({ home, env: { DSH_PROFILE_DIR: profile, DSH_HOME: join(home, '.dsh') } })
    const inventory = await engine.syncInventory()
    assert.equal(inventory.homebrewed[0]?.dirty, true)
    await engine.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('exportSyncBundle writes a manifest of repo references, not sources', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-sync-'))
  try {
    const home = join(root, 'home')
    const profile = join(home, '.dsh', 'profiles', 'web')
    const gitPlugin = await makeGitPlugin(root, 'alpha')
    const localPlugin = await makeLocalPlugin(root, 'beta')
    await mkdir(profile, { recursive: true })
    await writeFile(join(profile, 'package.json'), JSON.stringify({
      dependencies: {
        '@local/alpha': `link:${gitPlugin.dir}`,
        '@local/beta': `link:${localPlugin}`,
        'web-plugin': '^1.2.0',
      },
    }))
    await writeFile(join(profile, 'cordis.patch.yml'), '- id: theme\n')

    const target = join(root, 'bundle')
    const engine = createEngine({ home, env: { DSH_PROFILE_DIR: profile, DSH_HOME: join(home, '.dsh') } })
    const result = await engine.exportSyncBundle(target, { settings: true })
    assert.equal(result.dir, target)
    assert.equal(result.plugins.length, 2)
    assert.equal(result.plugins.find((plugin) => plugin.name === '@local/alpha')?.commit, gitPlugin.commit)
    assert.equal(existsSync(join(target, 'homebrewed')), false, 'no sources are copied')
    assert.equal(existsSync(join(target, 'settings', 'cordis.patch.yml')), true)
    const manifest = JSON.parse(await readFile(join(target, 'manifest.json'), 'utf8'))
    assert.equal(manifest.homebrewed[0].kind, 'git')
    assert.match(String(manifest.homebrewed[0].repo), /github\.com:alberto-carta\/alpha\.git/)
    assert.deepEqual(manifest.selected.settings, true)
    const readme = await readFile(join(target, 'README.md'), 'utf8')
    assert.match(readme, /cloned on the target/)
    assert.match(readme, /not under version control/)

    const skippedTarget = join(root, 'bundle-skip')
    const skipped = await engine.exportSyncBundle(skippedTarget, { plugins: ['@local/alpha'], registry: [], settings: false })
    assert.deepEqual(skipped.registry, [])
    assert.equal(existsSync(join(skippedTarget, 'settings', 'cordis.patch.yml')), false)
    await assert.rejects(
      engine.exportSyncBundle(join(root, 'empty'), { plugins: [], registry: [], settings: false }),
      /Select at least one plugin or the settings patch/,
    )
    await engine.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
