// @provenance new

import base from "../../eslint.config.base.mjs";

export default [
  ...base,
  {
    languageOptions: {
      parserOptions: {
        // This config file is not part of tsconfig.json; lint it with the default project instead.
        projectService: { allowDefaultProject: ["eslint.config.mjs"] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
];
