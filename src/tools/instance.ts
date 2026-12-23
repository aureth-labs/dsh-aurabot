// 仅框架可以生成实例后缀。权限检查仍按插件注册的原名执行。
const suffix = /__i[0-9a-f]{24}$/
export function originalToolName(name: string) {
  return name.replace(suffix, '')
}
