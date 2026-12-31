import React, { useState } from '../../../../client/core/ui/react.ts'
import { FlowNumber } from '../../../../client/core/ui/CountText.tsx'
import { MediaPlayer } from '../../../../client/core/ui/MediaPlayer.tsx'
import { Btn, Row } from '../../../../client/core/ui/ui.ts'
import { post } from '../../../../client/core/api/api.ts'

export function ScriptVoiceCheck() {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null as { ok: boolean; message: string } | null)
  async function check() {
    if (busy) return
    setBusy(true)
    setResult(null)
    try {
      const r = await post('/local/test', { slot: 'tts', qq: true })
      setResult({ ok: !!r.ok, message: r.message || '测试失败，请查看日志' })
    } catch {
      setResult({ ok: false, message: '未收到测试结果，请检查控制台连接' })
    } finally {
      setBusy(false)
    }
  }
  return <>
    <Row label="tts.mjs" hint="在「自定义服务」中配置脚本。测试会合成示例短句并检查 QQ 编码，不发送消息。">
      <div className="ab-flex">
        <Btn small disabled={busy} onClick={check}>{busy ? '正在测试…' : '测试 QQ 编码'}</Btn>
      </div>
    </Row>
    {result && <div className={result.ok ? 'ab-note' : 'ab-note warn'} role="status">{result.message}</div>}
  </>
}

export function VoicePreview({ src, start }: { src: string; start: number }) {
  const [seconds, setSeconds] = useState('')
  return <div className="voice-preview-result">
    <span className="voice-preview-time" role="status">
      {seconds && <>试听耗时 <FlowNumber value={seconds} /> 秒</>}
    </span>
    <MediaPlayer src={src} preload="metadata" autoPlay onReady={() => {
      if (!seconds) setSeconds(((performance.now() - start) / 1000).toFixed(2))
    }} />
  </div>
}
