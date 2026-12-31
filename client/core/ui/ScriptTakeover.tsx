import React from './react.ts'
import { get } from '../api/api.ts'
import { useEffect, useState } from './react.ts'

interface LocalScript {
  slot: string
  enabled: boolean
  active: boolean
  exists: boolean
  file: string
  path: string
}
export const scriptSlots = {
  voice: 'tts',
  asr: 'asr',
  imagegen: 'image',
  video: 'video',
  song: 'song',
}

export function useLocalScripts(enabled: boolean, config) {
  const [scripts, setScripts] = useState([] as LocalScript[])
  const revision = JSON.stringify(config || {})
  useEffect(() => {
    let current = true
    if (enabled)
      get('/local/status')
        .then((r) => {
          if (current) setScripts(r.list || [])
        })
        .catch(() => {
          if (current) setScripts([])
        })
    return () => {
      current = false
    }
  }, [enabled, revision])
  return scripts
}

export function ScriptTakeover({ script }: { script?: LocalScript }) {
  if (!script) return null
  if (!script.exists) return script.enabled ? <span className="ab-small">缺少 {script.file}，请在「自定义服务」中配置</span> : null
  const path = script.path
    .replaceAll('\\', '/')
    .split('/')
    .map(encodeURIComponent)
    .join('/')
    .replace(/^([A-Za-z])%3A/, '$1:')
  return (
    <span className="ab-small">
      {script.active ? '当前由 ' : '已保存 '}
      <a href={'vscode://file/' + path} title={script.path}>
        {script.file}
      </a>
      {script.active ? ' 接管' : '，未启用'}
    </span>
  )
}
