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
              { name: 'preload-helper', test: /vite[\\/]preload-helper/ },
              { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
              { name: 'motion', test: /node_modules[\\/](framer-motion|motion|motion-dom|motion-utils)[\\/]/ },
              { name: 'validation', test: /node_modules[\\/]zod[\\/]/ },
              // Quick capture uses both Radix dialogs and dropdowns. Claim their shared
              // primitives before TipTap can pull Floating UI into the editor chunk.
              { name: 'capture-controls', tags: ['$initial'], test: /node_modules[\\/](@radix-ui|@floating-ui|lucide-react)[\\/]/ },
              { name: 'capture', tags: ['$initial'], test: /src[\\/](shared|renderer[\\/]features[\\/]desktop)[\\/]/ },
              { name: 'prosemirror', test: /node_modules[\\/](prosemirror-[^\\/]+|orderedmap|w3c-keyname|rope-sequence)[\\/]/ },
              { name: 'editor', test: /node_modules[\\/]@tiptap[\\/]/ },
              { name: 'math', test: /node_modules[\\/]katex[\\/]/ },
              { name: 'highlight', test: /node_modules[\\/](lowlight|highlight\.js)[\\/]/ },
              { name: 'controls', test: /node_modules[\\/](@dnd-kit|@floating-ui|@radix-ui|@tanstack|cmdk|lucide-react)[\\/]/ },
              { name: 'd3', test: /node_modules[\\/]d3-[^\\/]+[\\/]/ },
              // Mermaid's entry calls its core factory at module evaluation time.
              // Keep static dependencies together, leaving diagram renderers lazy.
              { name: 'mermaid', test: /node_modules[\\/]mermaid[\\/]/ },
              { name: 'workspace-state', test: /src[\\/]renderer[\\/]stores[\\/]/ },
              { name: 'editor-feature', test: /src[\\/]renderer[\\/]features[\\/]editor[\\/]/ },
              { name: 'workbench-feature', test: /src[\\/]renderer[\\/]features[\\/]workbench[\\/]/ },
              { name: 'sync-feature', test: /src[\\/]renderer[\\/]features[\\/]sync[\\/]/ },
              { name: 'ai-agent', test: /src[\\/]renderer[\\/]features[\\/]ai[\\/]agent[\\/]/ },
              { name: 'ai-feature', test: /src[\\/]renderer[\\/]features[\\/]ai[\\/]/ },
              { name: 'share-card', test: /features[\\/]desktop[\\/](shareCard|shareText|ShareCardModal)\.tsx?$/ },
              { name: 'database-feature', test: /(features[\\/]database|shared[\\/]formula)[\\/]/ },
              // The sidebar imports drop helpers eagerly. Keep the board itself lazy.
              { name: 'canvas-feature', test: /features[\\/]canvas[\\/]/, entriesAware: true, includeDependenciesRecursively: false }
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
