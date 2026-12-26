import * as React from 'react'
import { useState } from '../../../../client/core/ui/react.ts'
import { post } from '../../../../client/core/api/api.ts'
import { useModels } from '../../../../client/core/ui/ModelAvailability.tsx'
import { setPath } from '../../../../client/core/ui/format.ts'
import { BoundField, Btn, Card, FieldSaved, Row, Select } from '../../../../client/core/ui/ui.ts'

function ChatModels({ draft, setDraft, list }) {
  const cm = draft.chatModels || {}
  const savedRoot = React.useContext(FieldSaved) as Record<string, any>
  const savedCm = savedRoot?.chatModels || {}
  const key = (m) => m.provider + '::' + m.model
  const val = (s) => (s && s.provider && s.model ? s.provider + '::' + s.model : '')
  const toSel = (v) => {
    const [p, ...m] = v.split('::')
    return v
      ? { provider: p, model: m.join('::'), reasoningEffort: '' }
      : { provider: '', model: '', reasoningEffort: '' }
  }
  const visionModels = (list || []).filter((m) => m.vision !== false)
  const base = [{ value: '', label: '跟随全局模型', desc: '使用全局设置中的模型' }].concat(
    (list || []).map((m) => ({
      value: key(m),
      label: m.name,
      desc: m.provider,
      group: m.provider,
    })),
  )
  const optsFor = (v) =>
    v && !base.some((o) => o.value === v)
      ? base.concat([
          {
            value: v,
            label: v.split('::').slice(1).join('::'),
            desc: '（DSH 里没找到）',
          },
        ])
      : base
  const setCm = (patch) => setDraft(setPath(draft, 'chatModels', { ...cm, ...patch }))
  return (
    <Card
      title="默认模型"
      desc="可以在分组中添加模型服务，为不同会话设置模型。会话单独选择的模型优先，保存后从下一条消息生效。"
    >
      <Row
        label="识图模型"
        hint="普通照片和截图可交给独立模型识别，聊天模型只接收描述。每张图会额外调用一次。表情包仍按表情库设置处理。"
        dirty={val(cm.vision) !== val(savedCm.vision)}
      >
        <Select
          ariaLabel="识图模型"
          value={val(cm.vision)}
          options={[
            { value: '', label: '跟随聊天模型', desc: '直接发送原图' },
            ...visionModels.map((m) => ({
              value: key(m), label: m.name, group: m.provider,
              desc: m.vision === true ? m.provider : m.provider + ' · 视觉能力待确认',
            })),
          ]}
          onChange={(v) => setCm({ vision: toSel(v) })}
        />
        {val(cm.vision) && list && !visionModels.some((m) => key(m) === val(cm.vision)) ? (
          <span className="ab-muted ab-small">所选模型不可用或不支持图片，请重新选择。</span>
        ) : null}
      </Row>
      <Row label="私聊默认模型" dirty={val(cm.privateDefault) !== val(savedCm.privateDefault)}>
        <Select
          ariaLabel="私聊默认模型"
          value={val(cm.privateDefault)}
          options={optsFor(val(cm.privateDefault))}
          onChange={(v) => setCm({ privateDefault: toSel(v) })}
        />
      </Row>
      <Row label="群聊默认模型" dirty={val(cm.groupDefault) !== val(savedCm.groupDefault)}>
        <Select
          ariaLabel="群聊默认模型"
          value={val(cm.groupDefault)}
          options={optsFor(val(cm.groupDefault))}
          onChange={(v) => setCm({ groupDefault: toSel(v) })}
        />
      </Row>
    </Card>
  )
}

export function GlobalModel({ draft, setDraft, toast }) {
  const savedRoot = React.useContext(FieldSaved) as Record<string, any>
  const savedModel = savedRoot?.model || {}
  const savedCur =
    savedModel.provider && savedModel.model ? savedModel.provider + '::' + savedModel.model : ''
  const { list, notice } = useModels()
  const [ping, setPing] = useState({})
  const key = (m) => m.provider + '::' + m.model
  const cur =
    draft.model.provider && draft.model.model ? draft.model.provider + '::' + draft.model.model : ''
  const curModel = cur && list ? list.find((m) => key(m) === cur) : null

  const noReasoning = Boolean(curModel && curModel.reasoning === null)
  const test = async (m) => {
    setPing({ ...ping, [key(m)]: '测速中…' })
    const r = await post('/model/ping', {
      provider: m.provider,
      model: m.model,
    })
    setPing((p) => ({
      ...p,
      [key(m)]: r.ok ? (r.ms / 1000).toFixed(1) + ' 秒' : '失败：' + (r.message || ''),
    }))
  }
  return (
    <div className="ab-grid">
      <Card
        title="聊天用的模型"
        desc="未单独指定模型的会话从下一条消息起使用这里的设置。"
      >
        {notice}
        <Row
          label="思考强度"
          hint={noReasoning ? '这个模型不支持思考强度，会自动忽略' : '聊天建议「低」，回得快'}
        >
          <BoundField path="model.reasoningEffort" draft={draft} setDraft={setDraft}>
            <Select
              value={draft.model.reasoningEffort || 'low'}
              disabled={noReasoning || !list?.length}
              onChange={(v) => setDraft(setPath(draft, 'model.reasoningEffort', v))}
              options={[
                { value: 'low', label: '低' },
                { value: 'high', label: '高' },
                { value: 'max', label: '最高' },
              ]}
            />
          </BoundField>
        </Row>
        <Row label="模型" dirty={cur !== savedCur}>
          <Select
            value={cur}
            disabled={!list?.length}
            options={[
              {
                value: '',
                label: '跟随 DSH 默认',
                desc: '和你在 DSH 里平时用的一样',
              },
            ].concat(
              (list || []).map((m) => ({
                value: key(m),
                label: m.name,
                desc: m.provider,
                group: m.provider,
              })),
            )}
            onChange={(v) => {
              const [p, ...m] = v.split('::')
              setDraft(
                setPath(
                  setPath(draft, 'model.provider', v ? p : ''),
                  'model.model',
                  v ? m.join('::') : '',
                ),
              )
            }}
          />
          {curModel ? (
            <Btn
              small
              onClick={() =>
                test({
                  provider: draft.model.provider,
                  model: draft.model.model,
                })
              }
            >
              测速
            </Btn>
          ) : null}
          {cur && ping[cur] ? <span className="ab-muted ab-small">{ping[cur]}</span> : null}
        </Row>
      </Card>
      <ChatModels draft={draft} setDraft={setDraft} list={list || []} />
    </div>
  )
}

export function ScopedModelFields({ values, change, scope = '分组', inherit = '跟随上级或全局设置' }) {
  const { list, notice } = useModels()
  const key = model => JSON.stringify([model.provider, model.model])
  const value = values.provider && values.model ? key(values) : ''
  const selected = list?.find(model => key(model) === value)
  return <>
    {notice}
    <Row label="聊天模型">
      <Select ariaLabel={scope + '聊天模型'} value={value}
        options={[
          { value: '', label: inherit },
          ...(value && !selected ? [{ value, label: values.model, desc: list ? '当前不可用' : '正在检查' }] : []),
          ...(list || []).map(model => ({ value: key(model), label: model.name || model.model, group: model.provider, desc: model.provider })),
        ]}
        onChange={next => {
          const match = list?.find(model => key(model) === next)
          change({ provider: match?.provider || '', model: match?.model || '', reasoningEffort: '' })
        }} />
    </Row>
    <Row label="思考强度" hint={selected?.reasoning === null ? '该模型不支持设置思考强度' : undefined}>
      <Select ariaLabel={scope + '思考强度'} value={values.reasoningEffort || ''}
        disabled={!value || selected?.reasoning === null}
        options={[{ value: '', label: '跟随默认设置' }, { value: 'low', label: '低' },
          { value: 'high', label: '高' }, { value: 'max', label: '最高' }]}
        onChange={reasoningEffort => change({ reasoningEffort })} />
    </Row>
  </>
}

export function ScopedModel({ values, change }) {
  return <Card title="分组模型" desc="选择当前分组的聊天模型。留空时沿用上级或全局设置。">
    <ScopedModelFields values={values} change={change} />
  </Card>
}

function Model({ draft, setDraft }) {
  return <ScopedModel values={draft.ext?.llm || {}}
    change={patch => setDraft(previous => setPath(previous, 'ext.llm', { ...previous.ext?.llm, ...patch }))} />
}

export { ChatModels, Model }
