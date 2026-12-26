export interface CanvasGroup {
  // 旧版根目录分类升级为可启停的分组，保留原先的全局服务可见性。
  sharedRoot?: boolean
  id: string
  parentId: string | null
  label: string
  enabled: boolean
  order: number
}

export interface CanvasInstance {
  id: string
  packageId: string
  moduleId: string
  instance: string
  enabled?: boolean
  label?: string
  groupId: string
  order: number
}

export interface CanvasTree {
  format: 1
  rootId: string
  revision: number
  groups: CanvasGroup[]
  packages: { id: string; name: string }[]
  instances: CanvasInstance[]
}

export interface AddInstance {
  moduleId: string
  groupId: string
  revision: number
  adapter: boolean
}
