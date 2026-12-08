import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 挂载子路径：所有资源与路由都以 /h3-runninghub/ 为前缀，
// 直接打开与刷新均可用（后端对非 API 路径回退到 index.html）。
export default defineConfig({
  base: "/h3-runninghub/",
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      "/h3-runninghub/api": "http://127.0.0.1:4173",
      "/site-header.js": "http://127.0.0.1:4173",
    },
  },
});
