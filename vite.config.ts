import { defineConfig } from "vite";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({

  // ★V244b (A-226): PC の入口は 2 つ＝メモアニマの窓（index.html）と、トーンとペンの種類の別ウィンドウ（kindpanel.html）
  build: {
    rollupOptions: {
      input: {
        index: "index.html",
        kindpanel: "kindpanel.html",
      },
    },
  },

  // M6-1: ffmpeg.wasm は内部で Worker を生成するため事前バンドルから除外
  // （除外しないと dev で worker の URL 解決が壊れる）
  optimizeDeps: {
    exclude: ["@ffmpeg/ffmpeg", "@ffmpeg/util"],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
