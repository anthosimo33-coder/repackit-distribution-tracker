import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Code généré Convex + artefacts de test (jamais commités) : pas de lint.
    "convex/_generated/**",
    "playwright-report/**",
    "test-results/**",
    // App mobile Capacitor : projet npm à part (mobile/package.json), avec
    // ses propres node_modules et des sources natives générées.
    "mobile/**",
  ]),
]);

export default eslintConfig;
