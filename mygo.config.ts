import { defineConfig } from "mygo-cli";

export default defineConfig({
  name: "FlowBook",
  slug: "flowbook",
  identifier: "com.flowbook.app",
  version: "0.2.0",
  copyright: "© 2026 FlowBook",
  // `mygo dev` runs devCommand and loads devUrl; `mygo build` runs
  // buildCommand and embeds frontendDist into the app.
  devUrl: "http://localhost:5173",
  devCommand: "npm run dev:web",
  buildCommand: "npm run build:web",
  frontendDist: "dist",
  bindings: "src/mygo.ts",
  out: "build",
  // Signed auto-updates: run `mygo keygen`, paste `mygo-update.pub` into
  // `publicKey`, and point `github` (owner/repo) or `url` at your release host.
  // updates: {
  //   publicKey: "",
  //   github: "your-name/flowbook",
  //   changelog: "CHANGELOG.md",
  // },
});
