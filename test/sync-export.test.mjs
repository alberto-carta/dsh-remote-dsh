import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEngine } from '../index.js'

test('syncInventory separates homebrewed plugins from registry plugins', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-sync-'))
  try {
    const home = join(root, 'home')
    const profile = join(home, '.dsh', 'profiles', 'web')
    const plugin = join(root, 'plugins', 'my-plugin')
    await mkdir(join(plugin, 'src'), { recursive: true })
    await writeFile(join(plugin, 'index.js'), 'export function apply() {}\n')
    await writeFile(join(plugin, 'package.json'), JSON.stringify({ name: '@local/my-plugin', version: '1.2.3' }))
    await mkdir(join(profile, 'node_modules', 'web-plugin'), { recursive: true })
    await writeFile(join(profile, 'node_modules', 'web-plugin', 'package.json'), JSON.stringify({ name: 'web-plugin', version: '0.9.1' }))
    await writeFile(join(profile, 'package.json'), JSON.stringify({
      name: 'dsh-profile-web',
      dsh: { profile: { bundles: ['@local/my-plugin', 'web-plugin'] } },
      dependencies: { '@local/my-plugin': `link:${plugin}`, 'web-plugin': '^0.9.0' },
    }))
    await writeFile(join(profile, 'cordis.patch.yml'), '- id: x\n  name: x\n')

    const engine = createEngine({ home, env: { DSH_PROFILE_DIR: profile, DSH_HOME: join(home, '.dsh') } })
    const inventory = await engine.syncInventory()
    assert.equal(inventory.profileDir, profile)
    assert.deepEqual(inventory.homebrewed, [{ name: '@local/my-plugin', path: plugin, exists: true }])
    assert.deepEqual(inventory.web, [{ name: 'web-plugin', version: '0.9.1' }])
    assert.deepEqual(inventory.bundles, ['@local/my-plugin', 'web-plugin'])
    assert.equal(inventory.settings.patchBytes > 0, true)
    await engine.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('exportSyncBundle copies homebrewed sources and the settings patch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-sync-'))
  try {
    const home = join(root, 'home')
    const profile = join(home, '.dsh', 'profiles', 'web')
    const plugin = join(root, 'plugins', 'my-plugin')
    await mkdir(join(plugin, 'src'), { recursive: true })
    await mkdir(join(plugin, 'node_modules', 'dep'), { recursive: true })
    await writeFile(join(plugin, 'index.js'), 'export function apply() {}\n')
    await writeFile(join(plugin, 'src', 'util.js'), 'export const value = 1\n')
    await writeFile(join(plugin, 'node_modules', 'dep', 'index.js'), 'throw new Error("must not be copied")\n')
    await writeFile(join(plugin, 'package.json'), JSON.stringify({ name: '@local/my-plugin', version: '1.0.0' }))
    await mkdir(profile, { recursive: true })
    await writeFile(join(profile, 'package.json'), JSON.stringify({
      dependencies: { '@local/my-plugin': `link:${plugin}`, 'gone-plugin': 'link:/nonexistent/plugin' },
    }))
    await writeFile(join(profile, 'cordis.patch.yml'), '- id: theme\n  name: theme\n')

    const target = join(root, 'bundle')
    const engine = createEngine({ home, env: { DSH_PROFILE_DIR: profile, DSH_HOME: join(home, '.dsh') } })
    const result = await engine.exportSyncBundle(target)
    assert.equal(result.dir, target)
    assert.equal(result.copied.length, 1)
    assert.equal(result.missing.length, 1)
    assert.equal(result.missing[0]?.name, 'gone-plugin')
    const copies = join(target, 'homebrewed', 'local__my-plugin')
    assert.equal(existsSync(join(copies, 'index.js')), true)
    assert.equal(existsSync(join(copies, 'src', 'util.js')), true)
    assert.equal(existsSync(join(copies, 'node_modules')), false, 'dependencies are reinstalled, not copied')
    assert.equal(existsSync(join(target, 'settings', 'cordis.patch.yml')), true)
    const manifest = JSON.parse(await readFile(join(target, 'manifest.json'), 'utf8'))
    assert.equal(manifest.homebrewed[0].name, '@local/my-plugin')
    assert.equal(manifest.missing[0].name, 'gone-plugin')
    assert.match(await readFile(join(target, 'README.md'), 'utf8'), /DSH sync bundle/)
    await engine.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('exportSyncBundle honours the selection and the settings toggle', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-sync-'))
  try {
    const home = join(root, 'home')
    const profile = join(home, '.dsh', 'profiles', 'web')
    const plugins = []
    for (const name of ['alpha', 'beta']) {
      const dir = join(root, 'plugins', name)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'index.js'), 'export function apply() {}\n')
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name: `@local/${name}`, version: '1.0.0' }))
      plugins.push(dir)
    }
    await mkdir(profile, { recursive: true })
    await writeFile(join(profile, 'package.json'), JSON.stringify({
      dependencies: {
        '@local/alpha': `link:${plugins[0]}`,
        '@local/beta': `link:${plugins[1]}`,
        'web-one': '^1.0.0',
        'web-two': '^2.0.0',
      },
    }))
    await writeFile(join(profile, 'cordis.patch.yml'), '- id: theme\n')

    const target = join(root, 'bundle')
    const engine = createEngine({ home, env: { DSH_PROFILE_DIR: profile, DSH_HOME: join(home, '.dsh') } })
    const result = await engine.exportSyncBundle(target, {
      plugins: ['@local/alpha'],
      registry: ['web-one'],
      settings: false,
    })
    assert.deepEqual(result.copied.map((entry) => entry.name), ['@local/alpha'])
    assert.deepEqual(result.web.map((entry) => entry.name), ['web-one'])
    assert.deepEqual(result.settings, [])
    assert.equal(existsSync(join(target, 'homebrewed', 'local__beta')), false)
    assert.equal(existsSync(join(target, 'settings', 'cordis.patch.yml')), false)
    const manifest = JSON.parse(await readFile(join(target, 'manifest.json'), 'utf8'))
    assert.deepEqual(manifest.selected, {
      homebrewed: ['@local/alpha'],
      registry: ['web-one'],
      settings: false,
    })
    await assert.rejects(
      engine.exportSyncBundle(target, { plugins: [], registry: [], settings: false }),
      /Select at least one plugin or the settings patch/,
    )
    await engine.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
