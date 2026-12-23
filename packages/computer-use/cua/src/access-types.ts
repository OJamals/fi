/** Client-safe Computer Use permission observations, saved application decisions, and live Session applications. */
import type { CuaApplicationGrant, CuaApplicationId } from './application-types.ts'
export type { CuaApplicationGrant, CuaApplicationId } from './application-types.ts'

/** macOS privileges used by the native provider. */
export type CuaSystemPermission = 'accessibility' | 'screenRecording'
/** Observed macOS process; the helper and its parent may differ from the TCC owner. */
export interface CuaPermissionProcess {
  pid: number
  path?: string | undefined
  name?: string | undefined
}
/** Native access observations tagged with the provider's CUA platform; distinct from Node process.platform values. */
export type CuaSystemPermissionState = {
  platform: 'darwin'
  accessibility: boolean
  screenRecording: boolean
  helper: CuaPermissionProcess
  parent: CuaPermissionProcess
  /** Application macOS reports as responsible for the helper, captured at startup; absent when it cannot be identified. */
  launchApplication?: { name: string; path: string; icon?: string | undefined } | undefined
} | {
  platform: 'windows'
  sessionLocked: boolean | null
  captureAvailable: boolean
  elevated: boolean
  helper: Omit<CuaPermissionProcess, 'pid'>
}
/** Saved grants and denied applications, independent of native permission checks and icons. */
export interface CuaApplicationState {
  allowedApps: readonly CuaApplicationGrant[]
  /** Persistent denials and revoked-session refusals, excluding saved grants. */
  blockedApps: readonly CuaApplicationGrant[]
  persistentAvailable: boolean
}

/** Only explicit settings actions may change privileges. No native operation is exposed to the browser. */
export type ComputerUseRequest =
  | { action: 'status' }
  | { action: 'enable'; enabled: boolean }
  | { action: 'systemInput'; enabled: boolean }
  | { action: 'request'; permission: CuaSystemPermission; locale: string }
  | { action: 'revoke' | 'askAgain'; id: CuaApplicationId }

/** Permissions visible to the profile owner. Process details and native handles stay on the Host. */
export interface ComputerUseSettings {
  enabled: boolean
  systemInput: boolean
  permissions?: { accessibility: boolean; screenRecording: boolean } | { captureAvailable: boolean }
  applications?: CuaApplicationState
  failure?: string
}

/** Opaque selection for one approved app and window in a single turn. */
export type CuaPreviewId = import('@deepseek-ai/dsh-brand').Branded<'CuaPreviewId'>

/** Session-local status. The optional image is an ephemeral PNG for the current viewer. */
export interface CuaActivity {
  application: string
  action: 'reading' | 'typing' | 'scrolling' | 'pointing' | 'working'
  preview: CuaPreviewId | null
  png?: string
  unavailable?: true
}
