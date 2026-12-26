import { describe, expect, it } from 'vitest'
import { OFFLINE_ROOTS } from './precache-plan.ts'
import { serviceWorker } from './service-worker.ts'

/** Runs the plugin over a small bundle and returns the worker it writes. */
function build(headers: Record<string, string>, asset = 'assets/a-1.js') {
  let source = ''
  const chunk = {
    type: 'chunk',
    fileName: asset,
    isEntry: true,
    imports: [],
    moduleIds: OFFLINE_ROOTS,
  }
  const { generateBundle } = serviceWorker(headers)
  if (typeof generateBundle !== 'function') throw new Error('No hook')
  generateBundle.call(
    {
      environment: {
        config: { publicDir: new URL('../public', import.meta.url).pathname },
      },
      error: (message: string) => {
        throw new Error(message)
      },
      emitFile: (file: { source: string }) => (source = file.source),
    } as never,
    {} as never,
    { [asset]: chunk } as never,
    true,
  )
  return source
}

const CSP = { 'Content-Security-Policy': "default-src 'self'" }

describe('the worker file', () => {
  it('is the same for the same build, so nobody is asked to update', () => {
    expect(build(CSP)).toMatch(/shell-[0-9a-f]{12}/)
    expect(build({ ...CSP })).toBe(build(CSP))
  })

  it('changes with a hashed file', () => {
    expect(build(CSP, 'assets/a-2.js')).not.toBe(build(CSP))
  })

  it("changes with the shell's headers alone, which the worker keeps", () => {
    expect(build({ 'Content-Security-Policy': "default-src 'none'" })).not.toBe(
      build(CSP),
    )
  })
})
