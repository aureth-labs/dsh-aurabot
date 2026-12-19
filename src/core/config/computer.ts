import { isObj } from './state/shared.ts'

// How much of this computer one bot may touch.
// - off: never touches the computer.
// - isolated: what upgraded installs had before this setting. Local work runs in a separate worker.
// - workspace: the owner's private chat runs commands directly; writes stay inside the workspace.
// - full: the owner's private chat runs commands with no sandbox.
export const COMPUTER_MODES = ['off', 'isolated', 'workspace', 'full'] as const
export type ComputerMode = (typeof COMPUTER_MODES)[number]
export interface ComputerSetting {
  mode: ComputerMode
  // Ask the owner before leaving the sandbox or running a command the danger rules flag.
  ask: boolean
}
// A bot's own entry overrides only the fields it sets.
export interface ComputerConfig extends ComputerSetting {
  bots: Record<string, Partial<ComputerSetting>>
}

export const COMPUTER_DEFAULTS: ComputerConfig = { mode: 'workspace', ask: true, bots: {} }

export const computerKey = (platform: string, botId: string) => platform + ':' + botId

function pick(raw: any): Partial<ComputerSetting> {
  return {
    ...(COMPUTER_MODES.includes(raw?.mode) && { mode: raw.mode }),
    ...(typeof raw?.ask === 'boolean' && { ask: raw.ask }),
  }
}

// An upgraded install has a stored config without this section. It keeps the
// access it had: isolated workers when the owner had full access, nothing otherwise.
export function normalizeComputer(raw: unknown, upgraded: { full: boolean } | null): ComputerConfig {
  const fallback: ComputerSetting = upgraded
    ? { mode: upgraded.full ? 'isolated' : 'off', ask: true }
    : COMPUTER_DEFAULTS
  const own = isObj(raw) ? raw : {}
  const bots = isObj(own.bots) ? own.bots : {}
  return {
    ...fallback,
    ...pick(own),
    bots: Object.fromEntries(
      Object.entries(bots)
        .filter(([key]) => /^[^:\s]+:\S+$/.test(key))
        .map(([key, value]) => [key, pick(value)] as const)
        .filter(([, value]) => Object.keys(value).length),
    ),
  }
}

export function computerOf(cfg: any, scope?: { platform?: string; botId?: string } | null): ComputerSetting {
  const all = cfg?.computer
  const own = scope?.platform && scope?.botId ? all?.bots?.[computerKey(scope.platform, scope.botId)] : undefined
  return { mode: 'off', ask: true, ...pick(all), ...pick(own) }
}

export const directComputer = (s: ComputerSetting) => s.mode === 'workspace' || s.mode === 'full'

// The DSH session knobs one setting maps to.
export function sessionKnobs(s: ComputerSetting) {
  return {
    sandbox: s.mode === 'full' ? 'danger-full-access' : 'workspace-write',
    approval: s.ask ? 'ask' : 'never',
  } as const
}
