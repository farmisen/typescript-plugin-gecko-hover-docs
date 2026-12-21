# Release the pilot tarball

In the repository's GitHub settings, the `release` environment allows the branch
`main`. Store the private half of a dedicated write-enabled repository deploy key
as the `RELEASE_DEPLOY_KEY` secret in that environment. If a branch ruleset
requires pull requests, allow this deploy key to bypass that requirement for
the release commit.

1. From **Actions → Release**, choose **Run workflow** on `main`.
2. Choose `patch`, `minor`, or `major` and run it. From `0.0.0`, `minor` produces
   `v0.1.0` and `typescript-plugin-gecko-idl-docs-0.1.0.tgz`.
3. Check the run and the release asset. The workflow runs CI, bumps the npm
   manifest and lockfile, and verifies the tarball in a clean install. It stores
   the asset in a draft, pushes the version-only commit and tag together, and
   publishes the draft on GitHub Releases.

## Recover a failed release

- If `main` advanced before the draft was created, start a fresh run from `main`.
- If a draft exists and the push failed, check whether the release tag exists
  on GitHub. When neither the version commit nor its tag landed, remove the
  stale draft before starting a fresh run from `main`.
- If the push succeeded and only publication failed, check that the draft asset
  matches the version at the tag. Publish that draft from GitHub Releases.
