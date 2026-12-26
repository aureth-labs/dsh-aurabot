import { closeSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

function running(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export async function acquireBuildLock(path) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const descriptor = openSync(path, 'wx')
      writeFileSync(descriptor, String(process.pid))
      return () => {
        try {
          closeSync(descriptor)
        } catch {}
        try {
          if (readFileSync(path, 'utf8').trim() === String(process.pid)) rmSync(path)
        } catch {}
      }
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const owner = readFileSync(path, 'utf8').trim()
      const pid = Number(owner)
      if (pid && running(pid)) return null
      if (!owner && attempt < 4) {
        await new Promise((resolve) => setTimeout(resolve, 25))
        continue
      }
      if (existsSync(path) && readFileSync(path, 'utf8').trim() === owner) rmSync(path)
    }
  }
  return null
}
