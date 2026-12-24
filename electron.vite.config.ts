import { defineConfig } from 'electron-vite'
import { randomUUID } from 'node:crypto'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const devNonce = randomUUID()

export default defineConfig({
  main: {},
  // A sandboxed preload must be a self-contained CommonJS entry.
  preload: {
    build: {
      externalizeDeps: false,
      rolldownOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } }
    }
  },
  renderer: {
    server: { host: '127.0.0.1' },
    build: {
      minify: true,
      cssMinify: true,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [{ name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ }]
          }
        }
      }
    },
    plugins: [
      react(), tailwindcss(),
      {
        // Permit React's inline Fast Refresh preamble only on the local dev server.
        name: 'hjm-dev-csp',
        apply: 'serve',
        config: () => ({ html: { cspNonce: devNonce } }),
        transformIndexHtml(html) {
          return html.replace("script-src 'self'", `script-src 'self' 'nonce-${devNonce}'`)
            .replace("connect-src 'self'", "connect-src 'self' ws://127.0.0.1:*")
        }
      }
    ]
  }
})
