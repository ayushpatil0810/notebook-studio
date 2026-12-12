import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, URL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dependencies = {
  web: ["ai", "db", "security", "shared"],
  worker: ["ai", "db", "security", "shared"],
  ai: ["db", "security", "shared"],
  db: ["shared"],
  security: ["shared"],
  shared: [],
};

function workspaceName(filename) {
  const [folder, name] = relative(root, filename).split(sep);
  return folder === "apps" || folder === "packages" ? name : undefined;
}

export const workspaceImports = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      forbidden: "@repo/{{from}} cannot import @repo/{{to}}.",
      relative: "Import @repo/{{to}} through its package entry point.",
      next: "@repo/shared cannot import Next.js.",
    },
  },
  create(context) {
    const workspace = workspaceName(context.filename);
    if (!workspace || !Object.hasOwn(dependencies, workspace)) return {};

    function checkSource(source) {
      let specifier = source?.type === "Literal" ? source.value : undefined;
      if (
        source?.type === "TemplateLiteral" &&
        source.expressions.length === 0
      ) {
        specifier = source.quasis[0]?.value.cooked;
      }
      if (typeof specifier !== "string") return;

      if (
        workspace === "shared" &&
        (specifier === "next" || specifier.startsWith("next/"))
      ) {
        context.report({ node: source, messageId: "next" });
        return;
      }

      if (specifier.startsWith("@repo/")) {
        const target = specifier.split("/")[1];
        if (target !== workspace && !dependencies[workspace].includes(target)) {
          context.report({
            node: source,
            messageId: "forbidden",
            data: { from: workspace, to: target },
          });
        }
        return;
      }

      if (specifier.startsWith(".") || isAbsolute(specifier)) {
        const target = workspaceName(
          resolve(dirname(context.filename), specifier),
        );
        if (target && target !== workspace) {
          context.report({
            node: source,
            messageId: "relative",
            data: { to: target },
          });
        }
      }
    }

    return {
      ImportDeclaration: (node) => checkSource(node.source),
      ImportExpression: (node) => checkSource(node.source),
      ExportNamedDeclaration: (node) => checkSource(node.source),
      ExportAllDeclaration: (node) => checkSource(node.source),
    };
  },
};
