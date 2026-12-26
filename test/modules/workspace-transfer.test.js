import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tempV2Dir } from '../helpers/v2-data.js'
import { workspaceTransfer } from '../../src/core/runtime/workspace-transfer.ts'

async function setup() {
  const root = tempV2Dir(join(tmpdir(), 'workspace-transfer-'))
  const from = join(root, 'source')
  const to = join(root, 'copy')
  let active = from
  const transfer = workspaceTransfer(() => active)
  const name = join('sub', 'notes.txt')
  await mkdir(join(from, 'sub'), { recursive: true })
  await writeFile(join(from, name), 'original')
  return { from, to, name, transfer, activate: () => { active = to } }
}

test('工作区迁移保留原件，切换成功且二次确认后仅删除已校验文件', async () => {
  const { from, to, name, transfer, activate } = await setup()
  const result = await transfer({ from, to })
  assert.equal(result.ok, true, result.message)
  assert.equal(await readFile(join(to, name), 'utf8'), 'original')
  assert.equal((await transfer({ receipt: result.receipt })).ok, false)
  assert.equal(await readFile(join(from, name), 'utf8'), 'original')
  activate()
  await writeFile(join(from, 'new'), 'keep')
  const cleanup = { receipt: result.receipt, confirm: true }
  assert.equal((await transfer(cleanup)).ok, true)
  assert.deepEqual(await readdir(from), ['new'])
  assert.equal((await transfer(cleanup)).ok, false)
})
test('拒绝嵌套路径，未切换工作区及副本变化时保留原件', async () => {
  for (const changed of [false, true]) {
    const { from, to, name, transfer, activate } = await setup()
    assert.equal((await transfer({ from, to: join(from, 'inside') })).ok, false)
    const result = await transfer({ from, to })
    assert.equal(result.ok, true, result.message)
    if (changed) {
      activate()
      await writeFile(join(to, name), 'edited')
    }
    assert.equal((await transfer({ receipt: result.receipt, confirm: true })).ok, false)
    assert.equal(await readFile(join(from, name), 'utf8'), 'original')
  }
})
