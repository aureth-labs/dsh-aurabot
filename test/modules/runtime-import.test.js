import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveBuiltinImports } from '../../scripts/builtin-imports.mjs'

test('开发编译和发行构建都将适配器入口指向 JavaScript', () => {
  const manifest = { main: './src/plugin.ts', aurabot: { kind: 'adapter' } }
  const code = resolveBuiltinImports(
    'lib',
    'lib/packages/adapters/satori/package.json',
    JSON.stringify(manifest),
  )
  assert.deepEqual(JSON.parse(code), { ...manifest, main: './src/plugin.js' })
})

test('内置插件从源码或构建目录加载时，aurabot 都解析到同一份公共接口', () => {
  for (const ext of ['ts', 'js']) {
    const code = resolveBuiltinImports(
      'root',
      'root/packages/modules/example/index.' + ext,
      "import { h } from 'aurabot'",
    )
    assert.equal(code, 'import { h } from "../../../src/core/module/public-api.' + ext + '"')
  }
})

test('开发和安装入口仅加载 Cordis 4，并以类组件启动和卸载首次设置', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aurabot-startup-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  for (const entry of ['./dev.mjs', './index.mjs']) {
    const script = `
      import assert from 'node:assert/strict'
      import { registerHooks } from 'node:module'
      import { readFileSync } from 'node:fs'
      import { createFakeDsh } from './test/helpers/fake-dsh.js'
      registerHooks({ resolve(name, context, next) {
        if (name === '@koishijs/core' || name === '@cordisjs/plugin-http') throw Error('Unexpected legacy runtime: ' + name)
        const result = next(name, context)
        if (name === 'cordis') {
          const manifest = JSON.parse(readFileSync(new URL('../package.json', result.url), 'utf8'))
          if (!manifest.version.startsWith('4.')) throw Error('Unexpected Cordis ' + manifest.version)
        }
        return result
      } })
      const { default: Plugin, name, inject, apply } = await import(process.argv[1])
      assert.equal(typeof apply, 'function')
      assert.equal(typeof Plugin, 'function')
      // DSH 0.4.1 用只读 prototype 区分类组件和返回 effect 的函数插件。
      assert.equal(Object.getOwnPropertyDescriptor(Plugin, 'prototype')?.writable, false)
      assert.equal(Plugin.name, name)
      assert.equal(Plugin.inject, inject)
      const fake = createFakeDsh({})
      try {
        const app = new Plugin(fake.ctx)
        assert.ok(app.ready instanceof Promise)
        await app.ready
        assert.ok((await fake.call('/panel/bootstrap')).json().storageSetup)
      } finally {
        await fake.dispose()
      }
      assert.equal(fake.routes.size, 0)
    `
    const child = spawnSync(
      process.execPath,
      [
        ...(entry === './dev.mjs' ? ['--import', './scripts/builtin-resolution.mjs'] : []),
        '--input-type=module',
        '-e',
        script,
        entry,
      ],
      {
        env: { ...process.env, DSH_HOME: home, AURABOT_DATA_DIR: '' },
        encoding: 'utf8',
        timeout: 30000,
      },
    )
    assert.equal(child.status, 0, child.stderr || child.error?.message)
  }
})
