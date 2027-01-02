export const qqNotRunning = '未找到 QQ 进程，请先启动 QQ'
export const qqNotLoggedIn = '请在本机 QQ 客户端登录配置的机器人账号'
export const qqNotConnected = '内置协议端尚未连接 QQ，请确认客户端已登录'
export const qqWrongAccount = '本机 QQ 登录的账号与配置不一致，请切换到机器人账号'
export const qqBridgeWaiting = '正在等待内置协议端就绪'
export const qqBridgeTimeout = '等待内置协议端超时，配置已保存，但 WebSocket 尚未连接，请确认本机 QQ 已登录。正在自动重试'
export const qqLoginTimeout = '内置协议端已连接，但 QQ 登录信息核验超时，正在自动重试'

export function oneBotLoginHint(reason?: string) {
  return [qqNotRunning, qqNotLoggedIn, qqNotConnected, qqWrongAccount, qqBridgeWaiting, qqBridgeTimeout, qqLoginTimeout]
    .find(hint => hint === reason)
}
