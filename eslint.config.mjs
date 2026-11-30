import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";

const reactHooks = nextVitals.find((c) => c.plugins?.["react-hooks"])?.plugins["react-hooks"];

const config = [
  { ignores: [".next/**", "out/**", "src/generated/**", "public/**", "next-env.d.ts", ".superpowers/**"] },
  ...nextVitals,
  ...nextTs,
  {
    // The approved Phase 1 storefront reads browser storage and measures layout in effects.
    // React Compiler rules flag these as warnings; they are reviewed when the storefront moves to the database (Phase 4).
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/refs": "warn",
    },
  },
  { files: ["**/*.cjs"], rules: { "@typescript-eslint/no-require-imports": "off" } },
  prettier,
];

export default config;
