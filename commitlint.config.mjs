const types = [
  "feat",
  "fix",
  "refactor",
  "test",
  "docs",
  "chore",
  "ci",
  "perf",
  "build",
  "revert",
];
const scopes = [
  "web",
  "worker",
  "db",
  "ai",
  "security",
  "shared",
  "evals",
  "infra",
  "docs",
  "deps",
  "repo",
];
const headerPattern = /^[a-z]+\([a-z]+\): \S(?:.*\S)?$/u;

export default {
  extends: ["@commitlint/config-conventional"],
  defaultIgnores: false,
  plugins: [
    {
      rules: {
        "single-scope-header": ({ header }) => [
          typeof header === "string" &&
            headerPattern.test(header) &&
            header === header.toLowerCase(),
          "use one lowercase type(scope): summary header",
        ],
      },
    },
  ],
  rules: {
    "body-max-line-length": [0],
    "footer-max-line-length": [0],
    "header-max-length": [2, "always", 72],
    "scope-empty": [2, "never"],
    "scope-enum": [2, "always", scopes],
    "single-scope-header": [2, "always"],
    "subject-full-stop": [2, "never", "."],
    "type-enum": [2, "always", types],
  },
};
