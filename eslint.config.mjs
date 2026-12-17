import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
  globalIgnores(["node_modules", "main.js", "esbuild.config.mjs", "server", "deploy", "local-mcp", "docs"]),
  ...obsidianmd.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["eslint.config.mjs", "vitest.config.ts"],
        },
      },
    },
    rules: {
      // The declarative settings API needs Obsidian 1.13; the plugin supports older versions.
      "obsidianmd/settings-tab/prefer-setting-definitions": "off",
    },
  },
  {
    // The protocol harness pokes at private fields of the real sync classes.
    files: ["test/**/*.ts", "src/**/*.test.ts"],
    rules: {
      "obsidianmd/hardcoded-config-path": "off",
      "@typescript-eslint/no-this-alias": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-return": "off",
    },
  },
]);
