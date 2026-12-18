# Releasing Tend

For maintainers. A release is a signed tag; `.github/workflows/release.yml` does the rest, and waits for your click before it publishes.

## Before the first release

Only once, and only whoever owns the names can do it:

1. On npm, claim `tendcms` and `create-tend`, and `tend-cms` and `create-tendcms` so that nobody else has them. Publish a placeholder of each by hand, with a passkey.
2. On npm, in the settings of `tendcms` and of `create-tend`, add a **trusted publisher**: this repository, the workflow `release.yml` and the environment `release`. Then choose **Require two-factor authentication and disallow tokens**.
3. On GitHub, make an environment called `release`, with yourself as a required reviewer, that only tags matching `v*` can use.
4. Make sure `repository` in both packages' `package.json` names this repository. npm checks it against where the release was made.
5. Make a key to sign tags with, and add it to your GitHub account, so that GitHub shows its tags as verified.
6. Turn on **Private vulnerability reporting** in the repository's security settings: SECURITY.md sends people there.
7. Make the addresses work that messages and screens lead to: `tendcms.dev/docs/…`, `tendcms.dev/errors/…`, and the short ones in [the guide](README.md#about-these-pages). And make `tendcms.dev/releases.json` redirect to `https://github.com/tendcms/tend/releases/latest/download/releases.json`, which every site's update check reads. The release's page gets the file last, once npm and the image have the version, so nobody is told of one they can't have yet.
8. Take out the notes that say nothing is released yet: in `README.md`, `docs/README.md` and `SECURITY.md`.
9. After the first release, make the image public: on GitHub, the package **tend**, then **Package settings**, then **Change visibility**.

## Each release

1. Choose the version. Before 1.0, a new minor version can need something from people, and a patch can't.
2. Set it in `packages/tendcms/package.json` and `packages/create-tend/package.json`. They're always the same.
3. In `CHANGELOG.md`, give what's under **Unreleased** the heading `## [0.1.0] - 2026-12-01`, and leave an empty **Unreleased** above it. It's for the people who run Tend: say what they'll notice, and what they have to do. Anything about security goes under `### Security`.
4. In `releases.json`, add `{ "version": "0.1.0", "date": "2026-12-01", "security": false }`, with the changelog's day, and `true` if it has a **Security** part. It's what tells every site there's an update, and whether it's one to do soon. A version that's only tried out, like `0.2.0-beta.1`, isn't in it.
5. Make the site that later versions are upgraded from, and commit what it writes:

   ```
   pnpm build
   node scripts/make-fixture.mjs
   ```

6. Check it, the way the release will:

   ```
   node scripts/check-release.mjs v0.1.0
   ```

7. Merge it to `main`, and wait for CI there.
8. Look at last night's `lighthouse` and `nightly` runs.
9. Go through what only a person can check: a real iPhone and a real Android phone (writing a post, changing the hours), and a screen reader.
10. Sign the tag and push it:

    ```
    git tag --sign v0.1.0 --message "Tend 0.1.0"
    git push origin v0.1.0
    ```

11. When the release has been built and tried on three systems, approve the **publish** job.
12. The image, what's on npm, and the release's page follow by themselves. Watch them. Sites hear of the version once the release's page has `releases.json`, within a week.

## Checking an image

Every image is signed with [Cosign](https://docs.sigstore.dev/cosign/), keyless: the signature says it was made by `docker.yml` in this repository, and it's in Sigstore's public log. There's no key to keep. The image for each processor has a list of everything in it, an SPDX document, signed beside it the same way. Anyone can check either:

```
cosign verify ghcr.io/tendcms/tend:0 \
  --certificate-identity-regexp '^https://github\.com/tendcms/tend/\.github/workflows/docker\.yml@refs/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

cosign verify-attestation --type spdxjson ghcr.io/tendcms/tend:0.1.0-amd64 \
  --certificate-identity-regexp '^https://github\.com/tendcms/tend/\.github/workflows/docker\.yml@refs/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

A release's image is signed at its tag, `refs/tags/v0.1.0`, and the weekly one made again for Debian's and Node.js's fixes at `refs/heads/main`, so the pattern takes either.

## If it goes wrong

- **Before publishing:** nothing has happened. Delete the tag, fix it, and tag again.
- **While publishing:** run the job again. What's on npm already is left as it is.
- **After publishing:** npm doesn't let a version be replaced. Tell people not to use it, then fix it in a patch:

  ```
  npm deprecate tendcms@0.1.0 "Has a problem: use 0.1.1"
  npm deprecate create-tend@0.1.0 "Has a problem: use 0.1.1"
  ```

## Railway

The template is described in [deploy/railway](../deploy/railway/README.md). `.github/workflows/railway-check.yml` redeploys a test site made from it every week, and expects the newest version with the same content. To set that up:

1. Make a Railway project from the template, and set its site up.
2. Make a **project token** for it, in the project's settings.
3. On GitHub, make an environment called `railway` with the secret `RAILWAY_TOKEN`, and the repository variables `RAILWAY_CHECK_URL` (the site's address, with no slash at the end), `RAILWAY_SERVICE_ID` and `RAILWAY_ENVIRONMENT_ID`. The IDs are in the address of the service's page.
