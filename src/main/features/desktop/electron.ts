import { createRequire } from 'node:module'

// Keep vault services importable in plain Node without downloading or
// initializing the Electron application during headless tests.
const requireNative = createRequire(import.meta.url)
export function electron(): typeof import('electron') { return requireNative('electron') }
