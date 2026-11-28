import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vitest/config"

export default defineConfig({
  plugins: [tailwindcss()],
  build: { target: "es2023", outDir: "dist", emptyOutDir: true },
  // Stories and scenes need a DOM, which `bun test` at the root has none of,
  // so only vitest picks them up; `*.test.ts` runs under both.
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.ts", "src/**/*.story.ts", "src/**/*.scene.ts"],
  },
})
