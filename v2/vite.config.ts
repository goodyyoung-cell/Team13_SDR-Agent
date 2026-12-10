import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

// 사이드 패널과 설정 화면을 빌드한다. 백그라운드 스크립트는 scripts/build-background.mjs가 따로 묶는다.
export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "chrome120",
    rollupOptions: {
      input: {
        sidepanel: resolve(__dirname, "sidepanel.html"),
        options: resolve(__dirname, "options.html"),
      },
    },
  },
  test: { environment: "node" },
} as any);
