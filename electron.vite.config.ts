import { defineConfig } from 'electron-vite'
import { randomUUID } from 'node:crypto'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const devNonce = randomUUID()

export default defineConfig({
  // Bundle pure-JS main dependencies (zod, fractional-indexing) so packaged macOS
  // universal builds carry zero node_modules and rely solely on Electron's built-in node:sqlite.
  main: {
    build: {
      externalizeDeps: false
    }
  },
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
            groups: [
              { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
              // Keep the standalone quick-capture entry independent of TipTap and the studio controls.
              { name: 'capture-controls', test: /node_modules[\\/](@radix-ui[\\/]react-dialog|lucide-react)[\\/]/ },
              { name: 'prosemirror', test: /node_modules[\\/](prosemirror-[^\\/]+|orderedmap|w3c-keyname|rope-sequence)[\\/]/ },
              { name: 'editor', test: /node_modules[\\/]@tiptap[\\/]/ },
              { name: 'math', test: /node_modules[\\/]katex[\\/]/ },
              { name: 'highlight', test: /node_modules[\\/](lowlight|highlight\.js)[\\/]/ },
              { name: 'motion', test: /node_modules[\\/](framer-motion|motion|motion-dom|motion-utils)[\\/]/ },
              { name: 'controls', test: /node_modules[\\/](@dnd-kit|@floating-ui|@radix-ui|@tanstack|cmdk|lucide-react)[\\/]/ },
              { name: 'validation', test: /node_modules[\\/]zod[\\/]/ }
            ]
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
