import { accountOwners, type AccountConfig } from '../config/owners.ts'
import { privateTarget, targetKey, type Target } from '../pipeline/target.ts'

type Binding = { platform: string; id: string; instanceScoped?: boolean }
type Account = Binding & { status: string; selfId: string }

// Legacy platform bindings apply only to unmanaged accounts. New instances are
// explicitly scoped even when the connection panel has no module configuration.
export function connectionOwners(config: AccountConfig, account: Binding) {
  if (!account?.platform || !account.id) return []
  const owners = accountOwners(config, account.platform, account.id)
  return account.instanceScoped ? owners.filter(owner => owner.botId) : owners
}

export function onlineOwnerTargets(
  config: AccountConfig,
  accounts: readonly Account[],
): Target[] {
  const targets = new Map<string, Target>()
  for (const account of accounts) {
    if (account.status !== 'online' || !account.id || !account.selfId) continue
    for (const owner of connectionOwners(config, account)) {
      const target = privateTarget(account.platform, account.id, owner.userId)
      targets.set(targetKey(target), target)
    }
  }
  return [...targets.values()]
}
