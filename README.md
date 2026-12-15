# SwiftLoad

A small, cross-platform download manager built with **Rust, Tauri 2, React, TypeScript, and Vite**.

## MVP

- Add a direct HTTP/HTTPS URL and start downloading it.
- Stream to the user's Downloads folder; show received bytes and percentage when the server reports a size.
- Cancel an active download (partial file is removed).
- Avoid overwriting an existing filename by adding a numbered suffix.
- Check and install signed Tauri updates from GitHub Releases.

## Development

Requirements: Node.js 20+, Rust stable, and the [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
npm ci
npm run tauri dev
```

The frontend-only build can be checked with `npm run build`. Desktop packaging is performed on platform-native GitHub Actions runners.

## Release builds

Pushing a `v*` tag or manually dispatching **Build and publish release** builds Windows NSIS (`.exe` installer), Linux `.deb` and `.AppImage`, and macOS `.dmg`. The workflow creates a **draft** GitHub Release, so an owner can inspect all artifacts before publishing. Publishing is intentionally not automatic.

Before the release workflow can build signed updater bundles, configure these repository Actions values:

- Repository variable `TAURI_UPDATER_PUBLIC_KEY`: the public key that matches the already-existing updater signing key. Put only the public key here; do not rotate or replace the existing private key.
- Repository secret `TAURI_SIGNING_PRIVATE_KEY`: the existing Tauri updater private key (copy it as-is into the secret; workflow logs never print it).
- Repository secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: its password if that key has one.
- Actions workflow permissions must allow `contents: write` for the built artifacts and draft release.

The source config contains a nonfunctional public-key placeholder on purpose. CI replaces it with the repository variable at build time. Do not create a production tag until the public key matches the existing private signing key and all platform builds pass. The workflow relies on Tauri's signed `latest.json` metadata for updater checks; unsigned or mismatched updater bundles will be rejected.

## Notes / current scope

Downloads are direct transfers (no segmented/resumable downloads yet); redirects are handled by the HTTP client. File names are derived from the URL path. macOS DMG is built unsigned unless Apple signing/notarization credentials are configured separately; distribution outside development may require them. Keep updater signing material in GitHub Actions secrets only, never in this repository.
