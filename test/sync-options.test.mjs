import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createEngine,
  filterPatch,
  mergePatches,
  parseRepoFacts,
  patchNames,
  planPullActions,
  remoteLinkPlugins,
  splitPatch,
} from '../index.js'

const LOCAL_PATCH = `# local patch
- id: theme
  name: "@solvashq/dsh-theme"
  config:
    preference: dark
- id: model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: deepseek
`

const REMOTE_PATCH = `- id: theme
  name: "@solvashq/dsh-theme"
  config:
    preference: light
- id: extra
  name: "local-extra"
  config:
    on: true
`

test('splitPatch keeps the preamble and one block per entry', () => {
  const split = splitPatch(LOCAL_PATCH)
  assert.match(split.preamble, /# local patch/)
  assert.equal(split.blocks.length, 2)
  assert.deepEqual([...patchNames(LOCAL_PATCH)], ['@solvashq/dsh-theme', '@deepseek-ai/dsh-agent-default-model'])
})

test('filterPatch drops only the named plugins', () => {
  const filtered = filterPatch(LOCAL_PATCH, ['@solvashq/dsh-theme'])
  assert.doesNotMatch(filtered, /dsh-theme/)
  assert.match(filtered, /dsh-agent-default-model/)
  assert.match(filtered, /# local patch/)
})

test('mergePatches keeps remote options for unsynced plugins and local options for synced ones', () => {
  const merged = mergePatches(
    filterPatch(LOCAL_PATCH, ['@solvashq/dsh-theme']),
    REMOTE_PATCH,
    ['@deepseek-ai/dsh-agent-default-model'],
  )
  assert.match(merged, /preference: light/, 'the remote theme survives')
  assert.doesNotMatch(merged, /preference: dark/)
  assert.match(merged, /local-extra/, 'other remote rows survive')
  assert.match(merged, /dsh-agent-default-model/, 'the synced row comes from the bundle')
})

test('syncInventory reports which plugins have options in the patch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-options-'))
  try {
    const home = join(root, 'home')
    const profile = join(home, '.dsh', 'profiles', 'web')
    await mkdir(join(profile, 'node_modules', '@solvashq', 'dsh-theme'), { recursive: true })
    await writeFile(join(profile, 'node_modules', '@solvashq', 'dsh-theme', 'package.json'), JSON.stringify({ name: '@solvashq/dsh-theme', version: '1.5.0' }))
    const plugin = join(root, 'plugins', 'plain')
    await mkdir(plugin, { recursive: true })
    await writeFile(join(plugin, 'package.json'), JSON.stringify({ name: '@local/plain', version: '1.0.0' }))
    await writeFile(join(profile, 'package.json'), JSON.stringify({
      dependencies: { '@solvashq/dsh-theme': '1.5.0', '@local/plain': `link:${plugin}` },
      dsh: { profile: { bundles: ['@solvashq/dsh-theme', '@local/plain'] } },
    }))
    await writeFile(join(profile, 'cordis.patch.yml'), `- id: theme\n  name: "@solvashq/dsh-theme"\n  config:\n    preference: light\n`)
    const engine = createEngine({ home, env: { DSH_PROFILE_DIR: profile, DSH_HOME: join(home, '.dsh') } })
    const inventory = await engine.syncInventory()
    assert.equal(inventory.web.find((plugin) => plugin.name === '@solvashq/dsh-theme')?.hasOptions, true)
    assert.equal(inventory.homebrewed.find((plugin) => plugin.name === '@local/plain')?.hasOptions, false)
    await engine.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('exportSyncBundle omits the options of an excluded plugin', async () => {
  const root = await mkdtemp(join(tmpdir(), 'remote-dsh-options-'))
  try {
    const home = join(root, 'home')
    const profile = join(home, '.dsh', 'profiles', 'web')
    await mkdir(profile, { recursive: true })
    await writeFile(join(profile, 'package.json'), JSON.stringify({
      dependencies: { '@solvashq/dsh-theme': '1.5.0', '@deepseek-ai/dsh-agent-default-model': '1.0.0' },
      dsh: { profile: { bundles: [] } },
    }))
    await writeFile(join(profile, 'cordis.patch.yml'), LOCAL_PATCH)
    const target = join(root, 'bundle')
    const engine = createEngine({ home, env: { DSH_PROFILE_DIR: profile, DSH_HOME: join(home, '.dsh') } })
    const result = await engine.exportSyncBundle(target, {
      settings: true,
      withoutOptions: ['@solvashq/dsh-theme'],
    })
    assert.ok(result)
    const patch = await readFile(join(target, 'settings', 'cordis.patch.yml'), 'utf8')
    assert.doesNotMatch(patch, /dsh-theme/)
    const manifest = JSON.parse(await readFile(join(target, 'manifest.json'), 'utf8'))
    assert.deepEqual(manifest.selected.withoutOptions, ['@solvashq/dsh-theme'])
    await engine.dispose()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('pull planning matches local checkouts by repository URL', () => {
  const remotePlugins = [
    { name: '@local/alpha', path: '/r/alpha', repo: 'git@github.com:x/alpha.git', head: 'commit-b', dirty: false },
    { name: '@local/beta', path: '/r/beta', repo: 'git@github.com:x/beta.git', head: 'commit-c', dirty: false },
    { name: '@local/gamma', path: '/r/gamma', repo: 'git@github.com:x/gamma.git', head: 'commit-d', dirty: false },
    { name: '@local/delta', path: '/r/delta', repo: 'git@github.com:x/delta.git', head: 'commit-e', dirty: false },
  ]
  const localPlugins = [
    { name: '@local/alpha', kind: 'git', repo: 'git@github.com:x/alpha.git', commit: 'commit-b', dirty: false, path: '/l/alpha' },
    { name: '@local/beta', kind: 'git', repo: 'git@github.com:x/beta.git', commit: 'commit-a', dirty: false, path: '/l/beta' },
    { name: '@local/gamma', kind: 'git', repo: 'git@github.com:x/gamma.git', commit: 'commit-a', dirty: true, path: '/l/gamma' },
    { name: '@local/other', kind: 'local', repo: null, commit: null, dirty: false, path: '/l/other' },
  ]
  const plan = planPullActions({ remotePlugins, localPlugins })
  assert.equal(plan[0].action, 'unchanged')
  assert.equal(plan[1].action, 'update')
  assert.equal(plan[2].action, 'conflict')
  assert.match(plan[2].reason, /uncommitted/)
  assert.equal(plan[3].action, 'clone')
})

test('remote manifest and repo facts parse into a pull inventory', () => {
  const links = remoteLinkPlugins({
    dependencies: {
      '@local/alpha': 'link:/Users/u/.dsh/remote-dsh/repos/alpha',
      'web-plugin': '1.2.3',
    },
  })
  assert.deepEqual(links, [{ name: '@local/alpha', path: '/Users/u/.dsh/remote-dsh/repos/alpha' }])
  const facts = parseRepoFacts([
    'REPO\t/Users/u/repo\tgit@github.com:x/alpha.git\tabc1234\t0',
    'NONGIT\t/Users/u/plain',
  ].join('\n'))
  assert.equal(facts.get('/Users/u/repo').repo, 'git@github.com:x/alpha.git')
  assert.equal(facts.get('/Users/u/repo').dirty, false)
  assert.equal(facts.get('/Users/u/plain'), null)
})
