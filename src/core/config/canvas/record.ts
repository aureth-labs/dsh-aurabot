import type { CanvasInstance } from './tree.ts'

type Payload = Record<string, any>
type Switches = Pick<CanvasInstance, 'enabled' | 'label'>

// 在旧的模块配置接口与实例文件之间转换。目录树保存标识和开关，正文仅保留配置。
// baseEnabled 表示有独立开关的主适配器，此时 state.enabled 仍是适配器集合的总开关。
export function splitRecord(value: Payload, instance: string) {
  const body = { ...value }
  const switches: Switches = {}
  if (instance) {
    if (!Object.hasOwn(body, 'name')) delete body.id
    if (typeof body.label === 'string') switches.label = body.label
    if (typeof body.enabled === 'boolean') switches.enabled = body.enabled
    delete body.enabled
    delete body.label
  } else {
    delete body.id
    if (body.state) {
      body.state = { ...body.state }
      if (typeof body.state.baseEnabled === 'boolean') {
        switches.enabled = body.state.baseEnabled
        delete body.state.baseEnabled
        body.state.independentBase = true
      } else {
        if (typeof body.state.enabled === 'boolean') switches.enabled = body.state.enabled
        delete body.state.enabled
      }
    }
  }
  return { body, switches }
}

export function joinRecord(body: Payload, row: CanvasInstance) {
  if (row.instance) {
    if (!Object.hasOwn(body, 'name')) body.id = row.instance
    if (row.label !== undefined) body.label = row.label
    if (row.enabled !== undefined) body.enabled = row.enabled
  } else {
    body.id = row.moduleId
    if (body.state?.independentBase) {
      delete body.state.independentBase
      body.state.baseEnabled = row.enabled
    } else if (row.enabled !== undefined) {
      body.state = { ...body.state, enabled: row.enabled }
    }
  }
  return body
}
