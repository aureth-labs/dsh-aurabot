import { VoicePreview, ScriptVoiceCheck } from './VoicePreview.tsx'
import React, { useState } from '../../../../client/core/ui/react.ts'
import { AreaControl, FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { Btn, Row, Select } from '../../../../client/core/ui/ui.ts'
import { getPath, setPath } from '../../../../client/core/ui/format.ts'
import { post } from '../../../../client/core/api/api.ts'
import { voiceEngines } from '../../../../src/core/config/shape/voice-instance.ts'

export function VoiceInstance({ instance, config, onChange, running, runtimeHint = '', toast, scriptActive = false }) {
  const [text, setText] = useState('你好，这是我的声音。')
  const [src, setSrc] = useState('')
  const [start, setStart] = useState(0)
  const [busy, setBusy] = useState(false)
  const engine = voiceEngines.find(row => row.value === config.engine) || voiceEngines[0]
  const previewBlocked = runtimeHint || (!running ? '当前实例尚未运行。' : '')
  async function preview() {
    if (previewBlocked || busy || !text.trim()) return
    setStart(performance.now())
    setBusy(true)
    setSrc('')
    try {
      const voice = structuredClone(config)
      for (const { fields } of voiceEngines) for (const [path, , kind] of fields) {
        if (kind !== 'secret' || getPath(voice, path) !== '') continue
        const [key, child] = path.split('.')
        if (child) delete voice[key][child]
        else delete voice[key]
      }
      const result = await post('/ext/voice/i/' + encodeURIComponent(instance) + '/voice/test', { voice, text })
      if (!result.ok) throw Error(result.message || '试听失败')
      setSrc('data:' + result.mime + ';base64,' + result.data)
    } catch (error) {
      toast(error.message, 'err')
    } finally {
      setBusy(false)
    }
  }
  return <>
    {scriptActive && <ScriptVoiceCheck />}
    <Row label="选择供应商">
      <Select ariaLabel="选择供应商" options={voiceEngines} value={engine.value}
        onChange={value => onChange(setPath(config, 'engine', value))} />
    </Row>
    {engine.fields.map(([path, label, kind]) => {
      const value = getPath(config, path)
      const change = value => onChange(setPath(config, path, value))
      return <Row key={path} label={label}>
        {kind === 'text' ? <AreaControl className="ab-input wide" aria-label={label} rows={3}
          value={value ?? ''} onChange={event => change(event.target.value)} /> :
          <FieldControl className="ab-input wide" aria-label={label} value={value ?? ''}
            type={kind === 'secret' ? 'password' : kind === 'number' ? 'number' : 'text'}
            autoComplete={kind === 'secret' ? 'new-password' : 'off'}
            placeholder={kind === 'secret' && getPath(config, path + 'Set') ? '已保存，留空保留' : ''}
            onChange={event => change(kind === 'number' && event.target.value ? Number(event.target.value) : event.target.value)} />}
        {kind === 'secret' && getPath(config, path + 'Set') &&
          <Btn small onClick={() => change(value === null ? '' : null)}>{value === null ? '撤销移除' : '移除'}</Btn>}
      </Row>
    })}
    <Row className="ab-voice-preview-row" label="试听" hint={previewBlocked || '试听只验证合成。QQ 发送还需转码并取得回执，部分音频格式需要 FFmpeg。'}>
      <div className="voice-preview-input">
        <FieldControl className="ab-input wide" aria-label="试听文字" value={text} onChange={event => setText(event.target.value)} />
        <Btn small disabled={!!previewBlocked || busy || !text.trim()} onClick={preview}>{busy ? '正在生成…' : scriptActive ? '试听供应商' : '播放试听'}</Btn>
      </div>
    </Row>
    {src && <VoicePreview src={src} start={start} />}
  </>
}
