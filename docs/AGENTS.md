# AGENTS.md — Notebook Studio Documentation

Follow the [repository engineering guide](../AGENTS.md) and read the relevant specification before editing this directory.

## Non-Negotiable Engineering Invariants

- **Atomic commits and green tree.** Every commit MUST contain one independently reviewable change and pass the applicable checks before it is committed. Preserve the repository's engineering and security invariants when editing specifications, runbooks, prompts, or scoped guides.
- **Protected history and safe examples.** Never commit directly to `main`, bypass hooks, or include real credentials, `.env` files, test dumps, or large binary artifacts. Use placeholders in tracked configuration examples.

## Git Workflow & Atomic Commit Protocol

1. Follow the [repository Git protocol](../AGENTS.md#6-git-workflow--atomic-commit-protocol). Use `docs(docs): <imperative summary>` for documentation-only commits under `docs/` and `docs(repo): <imperative summary>` for repository-wide guidance changes that span the root and this directory. The root protocol defines the full type and scope lists, the lowercase 72-character header limit, and when to include a motivation or `BREAKING CHANGE:` footer.
2. Work on a short-lived task branch and rebase it onto the latest `main` before opening a PR. Inspect `git status` and `git diff`, stage specific paths or hunks, then review the staged diff. Use `--force-with-lease` only after rebasing your private feature branch.
3. Verify each staged change with `pnpm typecheck`, `pnpm lint`, and affected `pnpm test` suites. Check changed Markdown links, command examples, and agreement with related specs. Run `pnpm test:rls` or `pnpm eval:security` when the change affects the corresponding behavior. During the documentation-only bootstrap, run the available checks and report unavailable workspace scripts.
