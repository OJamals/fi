/** Schemastery fields for platform-specific native CUA configuration. */
import Schema from '@deepseek-ai/schemastery'
/** Fixed request-image target for screenshots when no model route selects one. */
export interface CuaScreenshotTargetConfig {
  /** Maximum long edge in pixels; byte-limit enforcement may reduce it further. */
  longEdge: number
  /** Hard encoded-byte limit before Base64 expansion; oversized screenshots are reduced further. */
  maxBytes: number
}

/** Validate an explicit screenshot target; omission resolves the target from the Agent's model route. */
export const CuaScreenshotTargetConfig: Schema<CuaScreenshotTargetConfig> = Schema.object({
  longEdge: Schema.number().step(1).min(1).max(16_384).required(),
  maxBytes: Schema.number().step(1).min(1024).required(),
})

/** Shared configuration fields extended by native platform providers. */
export const CuaConfigFields = {
  blockSystemInput: Schema.boolean(),
  previewSize: Schema.number().step(1).min(160).max(1280).default(640),
  previewIntervalMs: Schema.number().step(1).min(250).max(60_000).default(750),
  previewIdleMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(30_000),
  screenshotTarget: Schema.union([CuaScreenshotTargetConfig, Schema.const(undefined)]),
  helperPath: Schema.string(),
  buildTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(300_000),
  timeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(30_000),
  connectTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(5000),
  screenshotTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(5000),
  axTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(3000),
  maxSequenceSteps: Schema.number().step(1).min(2).max(32).default(8),
  verificationPollMs: Schema.number().step(1).min(1).max(5000).default(50),
  maxUnobservedScrolls: Schema.number().step(1).min(1).max(100).default(3),
  scrollObservationDelayMs: Schema.number().step(1).min(0).max(5000).default(120),
  hoverObservationDelayMs: Schema.number().step(1).min(0).max(5000).default(150),
  maxAppMatches: Schema.number().step(1).min(1).max(1000).default(20),
  maxClipboardBytes: Schema.number().step(1).min(1024).default(32 * 1024 * 1024),
  pasteReadTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(1000),
  maxRequestBytes: Schema.number().step(1).min(1024).default(1024 * 1024),
  dragDurationMs: Schema.number().step(1).min(1).max(5000).default(400),
  maxClickHoldMs: Schema.number().step(1).min(0).max(2 ** 31 - 1).default(5000),
  dragSteps: Schema.number().step(1).min(1).max(240).default(20),
  maxResponseBytes: Schema.number().step(1).min(1024).default(32 * 1024 * 1024),
  textEventIntervalMs: Schema.number().min(0).max(1000).default(0.25),
  graceMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(3000),
  maxElements: Schema.number().step(1).min(1).max(10000).default(2000),
  maxDepth: Schema.number().step(1).min(1).max(100).default(25),
}
