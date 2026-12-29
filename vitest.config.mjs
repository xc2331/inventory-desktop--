import { resolve } from 'node:path'
const src = resolve('src')
export default {
  resolve: { alias: { '@': src, src, '~': src } },
  test: {
    pool: 'threads',
    environment: 'jsdom',
    setupFiles: './tests/setup.js',
    globals: true,
    include: ['src/**/*.test.{js,jsx,ts,tsx}', 'tests/**/*.test.{js,jsx,ts,tsx}'],
    testTimeout: 10000
  }
}
