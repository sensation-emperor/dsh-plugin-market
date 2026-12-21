# Security policy

This repository publishes a DeepSeek Harness **plugin index**. DSH checks the index
format but treats its contents — titles, descriptions, sources — as third-party
claims, and installing a listed version runs that package's code on the user's
machine. Publication integrity is therefore the security boundary.

## Supported versions

The `main` branch is the only supported line. Always run validation on the latest
published revision.

## Reporting a vulnerability

Open a private security advisory via GitHub (*Security* → *Report a vulnerability*)
or contact the repository owner directly. Do not open a public issue for an
unreleased vulnerability. Please include the affected file/line and, for index
content issues, the plugin name and version.

## Threat model

| Threat | Mitigation in this repository |
| --- | --- |
| A malicious or compromised plugin source gets listed | Human verification before listing (docs/adding-plugins.md §0); pull-request review; every listing names an exact npm version or a **pinned Git commit**, so the code that runs is the code that was reviewed. |
| Index tampering between review and publication | CI re-validates on the production branch; deploys happen only from validated, reviewed commits; GitHub Pages serves an immutable artifact of that commit. |
| Bad metadata breaking DSH or misleading users | Full format validation (official DSH validator + schema + tests) gates every change; the empty catalog itself is tested. |
| Supply-chain compromise of validation tooling | Dependencies are pinned exact versions, minimal (one runtime library published by the DSH team plus `semver`), and installed with `--no-fund --no-audit` in CI from the public npm registry over HTTPS. |
| Secret leakage through the repository or CI | No secrets are used: deployment uses the workflow-scoped built-in `GITHUB_TOKEN` with least-privilege `permissions`. Never commit tokens; use GitHub Actions secrets if a future workflow ever needs one. |
| Injection through index content | The index is data. Validation scripts only parse JSON and never evaluate, template, or execute any string from it, and never contact the network. |

## Third-party source verification

Before a plugin is listed:

1. Verify the npm package exists, is public, is not deprecated, and declares a DSH
   bundle.
2. Verify each `publishTimestamp` and `version` against npm's metadata.
3. For Git sources, verify the commit SHA exists in the repository, corresponds to
   the version tag, and that the package builds a DSH bundle at that commit.
4. Verify `engines.dsh` matches the package's own declaration.
5. Record in the pull request where each fact came from.

## Git commit pinning

Every Git-sourced version **must** pin a full 40-hex commit SHA. Branches move; the
validator rejects them anyway. A pinned commit means review stays valid: the code a
user installs at version X is the code reviewed for version X. Note that fetching
by commit requires the server to allow it (GitHub and GitLab do).

## Dependency auditing

- Runtime dependencies: `@deepseek-ai/dsh-plugin-market-index` (the official DSH
  validator, pinned exact) and `semver` (pinned exact). Nothing else ships to
  production — the published artifact is JSON and icons.
- Dev dependencies: `ajv` (pinned exact) for schema validation.
- Review `package-lock.json` in every dependency PR; keep `npm outdated` clean;
  enable Dependabot alerts on the repository.

## Secrets management

- The repository stores no credentials. There are no tokens in workflow files; the
  deployment uses the built-in, workflow-scoped `GITHUB_TOKEN`.
- If you fork or extend this setup: add secrets only through GitHub Actions
  *Secrets*, grant minimal `permissions:` per workflow, and never echo secrets into
  logs.

## Supply-chain security

- Pinned exact dependency versions (`package.json` + `package-lock.json`).
- CI installs with `--no-fund --no-audit` and never runs lifecycle scripts from
  anything but the pinned, reviewed toolchain.
- The build/validate scripts never execute plugin code, never `eval` index content,
  and make no network requests.
- GitHub Actions are pinned by tag (actions/checkout@v5 etc.); bump them
  deliberately.

## Safe publishing practices

- Always edit `sources/plugins.json`; never hand-edit `index.json`
  (`npm run build --check` enforces consistency).
- One plugin (or one change) per pull request, with the verification evidence from
  above in the description.
- Wait for CI to be green before merging; the deploy workflow refuses to run
  otherwise.
- After deployment, verify the live URL returns the new content (docs/publishing.md
  §Verifying).
