import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireBuildLock } from '../../scripts/dev-build-lock.mjs'

test('development builds share one repository output lock', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aurabot-dev-lock-'))
  const lockPath = join(directory, 'build.lock')
  try {
    const release = await acquireBuildLock(lockPath)
    assert.equal(typeof release, 'function')
    assert.equal(await acquireBuildLock(lockPath), null)
    release()
    const releaseAgain = await acquireBuildLock(lockPath)
    assert.equal(typeof releaseAgain, 'function')
    releaseAgain()
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
