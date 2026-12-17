import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    fs: {
      // Allow importing shared/mumbai_pune_route.json from the monorepo root
      allow: [".."],
    },
  },
});
