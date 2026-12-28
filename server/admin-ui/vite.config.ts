import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'admin-mount-assets',
      apply: 'build',
      // Keep the preload scanner from resolving ./assets against the parent of a slashless mount.
      // index.html sets the base directory before activating these Vite-generated tags.
      transformIndexHtml: {
        order: 'post',
        handler: html => html
          .replace('</title>', '</title>\n    <template id="admin-assets">')
          .replace('</head>', '  </template>\n  </head>')
      }
    }
  ],
  build: {
    outDir: '../dist/admin',
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: 'motion', test: /node_modules[\\/](motion|framer-motion|motion-dom|motion-utils)[\\/]/ }
          ]
        }
      }
    }
  }
})
