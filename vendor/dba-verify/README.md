# Vendored `@devicebasedauth/verify`

A pinned copy of `packages/verify/src` (tests left out) from
[curtcox/device-based-auth](https://github.com/curtcox/device-based-auth) at commit
`2c4237c88bbe254677eac4ce86ebcf1f72fb3f6a` (2026-12-06). It is MIT-licensed, has no dependencies, and
is not yet published to npm. The vault uses it to verify DBA device credentials, DPoP proofs and
status lists (`src/auth.js`), and tests use its issuer helpers to mint credentials
(`test-utils/fake-dba.js`).

Do not edit these files. To update, copy the directory again from a newer DBA commit, update the hash
above, and run `npm test`. Once the package is on npm, replace this directory with the dependency.
