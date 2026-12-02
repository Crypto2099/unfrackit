# Contributing

## Branches

- `main` is production. A merge into `main` that changes the app deploys the production site.
- `staging` is the only way into `main`. A merge into `staging` that changes the app deploys the staging site, where
  the change is tested with real wallets, including the in-app browsers of mobile wallets, before it reaches production.

Every change goes through `staging`, including fixes to production and changes to the research tools under `tools/`.

## Making a change

1. Branch from `staging`. Name the branch for what it does, with a prefix such as `feature/`, `fix/` or `tools/`.
2. Open a pull request against `staging`. The `check` job (lint, unit tests and the production build) must pass.
3. Merge with a merge commit, the only merge method the repository allows. Every commit keeps the hash it had on its
   branch, because the UnFrack.It research records name commits by hash.

To bring a branch up to date with `staging` before review, rebase it onto `staging` rather than merging `staging` into
it. Once a commit is named somewhere outside the repository, such as in a research record, merge it as it is and do not
rebase it. GitHub does not require a branch to be up to date before merging, because the `check` job runs again on
`staging` after every merge.

## Releasing

1. Check that the `check` job passed on the latest commit of `staging` and that the staging site works.
2. Open a pull request from `staging` to `main`. The `Route` workflow fails any pull request into `main` from any
   branch but this repository's `staging`, so `main` only ever receives what was tested on `staging`.
3. Merge it with a merge commit.

A release that changes the app bumps `version` in both `package.json` and `src/version.json` (the footer reads the
latter), in a commit whose subject starts with the version, such as `v0.0.9 [BETA] ...`. A merge that changes nothing
the build reads, such as a research tool, does not deploy. Either deploy workflow can be run by hand.
