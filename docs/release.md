# Release Guide

The repository publishes two npm packages:

- `@pixelml/agenticflow-sdk`
- `@pixelml/agenticflow-cli`

All package work happens in the Node workspace. There is no Python or PyPI
release path in this repository.

## Preflight

Run the release gate from a clean worktree before creating a release tag:

```bash
bash scripts/release_readiness.sh
```

The gate performs `npm ci`, lint, TypeScript builds, both Vitest suites, a
production dependency audit, built CLI help and dry-run checks, and a clean
consumer install from the packed SDK and CLI tarballs. Use `--skip-install`
when dependencies were already reinstalled from the lockfile.

An authenticated public-API check is optional:

```bash
bash scripts/release_readiness.sh --skip-install --live-gate --env-file /path/to/.env
```

The env file is parsed as data and is never sourced as shell code. Ambient
environment values take precedence. The live gate requires
`AGENTICFLOW_API_KEY` and runs `doctor --strict`.

## Versioning

Release tags must match `cli-vX.Y.Z` or `sdk-vX.Y.Z` and contain a valid SemVer
version after the prefix. The workflow rejects malformed tags before invoking
npm.

If a CLI release depends on a new SDK version, stage and approve the SDK first,
then update the CLI's exact SDK dependency and stage the CLI.

## SDK or CLI release

1. Merge the release-ready change to the default branch.
2. Create and push the matching tag:

   ```bash
   git tag sdk-v1.7.1
   git push origin sdk-v1.7.1
   ```

   Use `cli-vX.Y.Z` for the CLI.
3. `.github/workflows/release-node.yaml` checks out the tag, installs from the
   lockfile, builds and tests the selected workspace, sets the package version,
   and stages the package with npm 11.15.0.
4. Inspect and approve the staged package with npm's 2FA challenge. A green
   workflow means the package is staged, not published. If the npmjs.com
   **Staged Packages** view is unavailable for the account, use the CLI:

   ```bash
   npx -y npm@11.15.0 stage list
   npx -y npm@11.15.0 stage view <stage-id>
   npx -y npm@11.15.0 stage approve <stage-id>
   ```
5. Verify the exact npm version:

   ```bash
   npm view @pixelml/agenticflow-sdk@1.7.1 version
   npm view @pixelml/agenticflow-cli@1.12.1 version
   ```

6. Create the GitHub Release only after npm shows the approved version:

   ```bash
   gh release create sdk-v1.7.1 --repo PixelML/agenticflow-cli --verify-tag --generate-notes
   ```

Substitute the CLI package and tag for CLI releases.

## Retry an existing tag

After a workflow fix reaches the default branch, use **Actions → Release &
Publish → Run workflow**, select that branch, and enter the existing release tag.
The job builds the selected tag with the updated workflow. Re-running an old run
does not use workflow changes made afterward.

Tag-push runs include npm provenance. Manual dispatches omit provenance because
the GitHub identity belongs to the dispatch branch rather than the tag being
built. Verify the checked-out tag and staged contents before approval.

Do not stage a version that is already staged or published. Review the existing
package instead. The staging workflow has read-only repository permissions;
GitHub Releases are created manually after npm approval.

Reference: https://docs.npmjs.com/staged-publishing/
