import { sandboxAdapterId } from '../../../../src/core/bot/sandbox.ts'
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

export function GlobalModel({ st, draft, setDraft, toast, save, onAddBot }) {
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
      {!st?.config?.modelConfirmed &&
      !(st?.connections || []).some(
        (row) => row.instanceId !== sandboxAdapterId && row.stage === 'connected',
      ) ? (
        <div className="ab-flex">
          <Btn
            kind="primary"
            onClick={async () => {
              if (await save({ ...draft, modelConfirmed: true })) onAddBot()
            }}
          >
            保存模型并接入机器人
          </Btn>
        </div>
      ) : null}
    </div>
  )
}

function Model({ draft, setDraft }) {
  const { list, notice } = useModels()
  return (
    <div className="ab-grid">
      {notice}
      <Card title="宿主模型" desc="来自 DSH 的模型列表。停用此配置后仍可查看和修改选择。">
        {list?.length ? list.map(m => (
          <Row key={m.provider + '::' + m.model} label={m.name || m.model}>
            {m.provider} · {m.model}
          </Row>
        )) : <p>暂无可用模型</p>}
      </Card>
      <ChatModels draft={draft} setDraft={setDraft} list={list || []} />
    </div>
  )
}

export { ChatModels, Model }
