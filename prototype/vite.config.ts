import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"

// One classic script and one stylesheet, which scripts/assemble.ts inlines
// into dist/lasso-prototype.html.
export default defineConfig({
  plugins: [tailwindcss()],
  build: {
    target: "es2022",
    // OUT lets parallel builds keep apart (scripts/preview.sh).
    outDir: process.env.OUT ?? "build",
    emptyOutDir: true,
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: {
      input: "src/main.ts",
      output: {
        format: "iife",
        entryFileNames: "app.js",
        assetFileNames: "app[extname]",
        inlineDynamicImports: true,
      },
    },
  },
})
