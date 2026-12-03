import { defineConfig } from 'vitest/config'

// Tests ALWAYS run against TEST_DATABASE_URL, never the dev/production DATABASE_URL.
export default defineConfig({
  test: {
    globalSetup: './test/global-setup.js',
    env: { DATABASE_URL: process.env.TEST_DATABASE_URL },
    fileParallelism: false, // test files share one database
  },
})
