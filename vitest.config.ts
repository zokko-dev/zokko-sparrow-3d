import { defineConfig } from 'vitest/config'

// Test files run in parallel, each in its own thread. No browser is used.
export default defineConfig({ test: { pool: 'threads', testTimeout: 30000 } })
