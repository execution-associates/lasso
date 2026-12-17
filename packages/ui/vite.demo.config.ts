// The public demo's bundle: the same app with the synthetic server installed
// (src/demo/), built as one script a static page can load beside lasso's CSS.
// `bun run demo` writes packages/ui/dist-demo; website/i-d-like-a-page-iigm
// copies it to site/js/lasso-demo/ (see that repo's docs/project-docs.md).
import { fileURLToPath } from "node:url"
import { defineConfig, mergeConfig } from "vite"
import base from "./vite.config.ts"

export default mergeConfig(
  base,
  defineConfig({
    base: "/js/lasso-demo/",
    // The wallpapers the demo uses are copied beside the bundle by the website;
    // skip copying every public file into dist-demo.
    publicDir: false,
    build: {
      outDir: "dist-demo",
      emptyOutDir: true,
      rollupOptions: {
        input: fileURLToPath(new URL("./src/demo/main.ts", import.meta.url)),
        output: {
          entryFileNames: "lasso-demo.js",
          chunkFileNames: "lasso-demo-[name].js",
          assetFileNames: (asset) =>
            asset.names?.some((name) => name.endsWith(".css"))
              ? "lasso-demo.css"
              : "assets/[name]-[hash][extname]",
        },
      },
    },
  }),
)
