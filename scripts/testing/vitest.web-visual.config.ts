import { defineConfig } from 'vitest/config'
import webConfig from './vitest.web.config.ts'

/** The opt-in pixel comparisons use the same host, browser and timing limits as Web e2e. */
export default defineConfig({
  ...webConfig,
  test: { ...webConfig.test, include: ['apps/web/visual/**/*.visual.ts'] },
})
