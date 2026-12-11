// @provenance new

import base from "../../eslint.config.base.mjs";

export default [
  ...base,
  {
    languageOptions: {
      parserOptions: {
        // This config file is plain JavaScript outside tsconfig.json; lint it with
        // the default project instead of failing to parse it.
        projectService: { allowDefaultProject: ["eslint.config.mjs"] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
];
