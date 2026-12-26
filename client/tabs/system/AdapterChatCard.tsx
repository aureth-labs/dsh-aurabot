import React from '../../core/ui/react.ts'
import { Btn, Card, Row, Select } from '../../core/ui/ui.ts'
import { PersonaChoice } from '../../core/ui/PersonaChoice.tsx'
import { ScopedModelFields } from '../../../packages/modules/llm/web/Panel.tsx'
import { adapterChatPatch, type AdapterChat } from '../../../src/core/config/adapter-chat.ts'

const inherit = '跟随分组或全局设置'

export function AdapterChatCard({ instance, personas, draft, setDraft, initialOpen }) {
  const values: AdapterChat = draft.adapterChat?.[instance] ?? {}
  const custom = Object.keys(values).length > 0
  const change = (patch?: Partial<AdapterChat>) => setDraft(prev => {
    const adapterChat = { ...prev.adapterChat }
    const next = patch ? adapterChatPatch({ ...adapterChat[instance], ...patch }) : {}
    if (Object.keys(next).length) adapterChat[instance] = next
    else delete adapterChat[instance]
    return { ...prev, adapterChat }
  })
  return <div id="ab-adapter-chat" tabIndex={-1}>
    <Card title="对话设置" collapsible defaultOpen={initialOpen}
      desc="仅对这份适配器生效。保存后从下一轮对话开始使用，会话中单独指定的模型仍然优先。"
      right={custom
        ? <Btn small onClick={() => change()}>恢复继承</Btn>
        : <small className="ab-muted">{inherit}</small>}>
      <ScopedModelFields scope="适配器" inherit={inherit} values={values.model ?? {}}
        change={patch => change({ model: { ...values.model, ...patch } })} />
      <PersonaChoice cards={personas} value={values.personaId} inherit={inherit}
        onChange={personaId => change({ personaId })} />
      <Row label="私聊回复前等待">
        <Select<NonNullable<AdapterChat['waitMode']> | ''> ariaLabel="私聊回复前等待" value={values.waitMode ?? ''}
          options={[{ value: '', label: inherit }, { value: 'adaptive', label: '跟随语速' },
            { value: 'fixed', label: '固定等待' }, { value: 'off', label: '立即提交' }]}
          onChange={mode => change({ waitMode: mode || undefined })} />
      </Row>
      <Row label="提供当前时间" hint="每轮对话向模型提供本机时间。">
        <Select ariaLabel="提供当前时间" value={values.timeContext === undefined ? '' : String(values.timeContext)}
          options={[{ value: '', label: inherit }, { value: 'true', label: '开启' }, { value: 'false', label: '关闭' }]}
          onChange={value => change({ timeContext: value === '' ? undefined : value === 'true' })} />
      </Row>
    </Card>
  </div>
}
