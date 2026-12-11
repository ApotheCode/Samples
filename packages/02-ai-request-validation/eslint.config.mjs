// @provenance new

import tseslint from "typescript-eslint";
import base from "../../eslint.config.base.mjs";

export default [
  ...base,
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },
  // This config file is plain JS outside tsconfig's include list, so the project
  // service cannot type it. Lint it without type information (the documented
  // typescript-eslint pattern); all TypeScript sources keep the type-checked rules.
  { files: ["eslint.config.mjs"], ...tseslint.configs.disableTypeChecked },
];
