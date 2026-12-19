import React from '../../core/ui/react.ts'
import { setPath } from '../../core/ui/format.ts'
import { Card, Row, Select, Switch } from '../../core/ui/ui.ts'

const MODES = [
  { value: 'off', label: '不用', desc: '主人私聊也不碰电脑' },
  {
    value: 'isolated',
    label: '隔离执行（旧版方式）',
    desc: '主人私聊不直接运行命令，本机任务交给独立执行者',
  },
  {
    value: 'workspace',
    label: '只在工作区',
    desc: '主人私聊直接运行命令、后台作业和定时任务；命令和文件工具能读整台电脑，只能写工作区。需要电脑上可用的沙箱，其他插件和 MCP 工具不受这条限制',
  },
  { value: 'full', label: '整台电脑', desc: '主人私聊运行命令不受沙箱限制' },
]

// Isolated execution is what upgraded installs keep. It is offered only where it is already set.
const modesFor = (current: string, extra: any[] = []) => [
  ...extra,
  ...MODES.filter((m) => m.value !== 'isolated' || current === 'isolated'),
]

export function ComputerCard({ st, draft, setDraft }) {
  const computer = draft.computer || { mode: 'off', ask: true, bots: {} }
  const set = (path: string, value: unknown) => setDraft(setPath(draft, 'computer.' + path, value))
  const direct = computer.mode === 'workspace' || computer.mode === 'full'
  const bots = (st.connections || []).filter((row) => row.platform)
  const keyOf = (row) => row.platform + ':' + (row.instanceId || row.instance || row.id)
  const setBot = (key: string, mode: string) => {
    const next = { ...(computer.bots || {}) }
    if (mode === 'default') delete next[key]
    else next[key] = { ...next[key], mode }
    set('bots', next)
  }
  return (
    <Card
      title="电脑"
      desc="只有主人私聊会直接操作电脑。群聊的本机任务在「聊天」里开启，总是交给独立执行者。"
    >
      <Row
        label="主人私聊能做到哪一步"
        hint="在直接操作和其他档位之间切换时开启新会话，旧会话可从侧栏查看。"
      >
        <Select
          ariaLabel="电脑范围"
          value={computer.mode}
          options={modesFor(computer.mode)}
          onChange={(v) => set('mode', v)}
        />
      </Row>
      {direct && (
        <Row
          label="越界时先问我"
          hint={
            (computer.mode === 'full' ? '运行危险命令前' : '写到工作区以外或运行危险命令前') +
            '，先在 DSH 或主人私聊里问你。关闭后不再询问，这类操作直接拒绝。'
          }
        >
          <Switch title="越界时先问我" on={computer.ask !== false} onChange={(v) => set('ask', v)} />
        </Row>
      )}
      {bots.length > 1 &&
        bots.map((row) => {
          const key = keyOf(row)
          const own = computer.bots?.[key]?.mode || 'default'
          return (
            <Row key={key} label={row.nickname || row.selfId || key} hint={'单独设置账号 ' + key}>
              <Select
                ariaLabel={'电脑范围 ' + key}
                compact
                value={own}
                options={modesFor(own, [{ value: 'default', label: '跟随上面的设置' }])}
                onChange={(v) => setBot(key, v)}
              />
            </Row>
          )
        })}
    </Card>
  )
}
