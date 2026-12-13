# Binary and data-file policy

Every file in this repository must have a known type. The secret scanner (`scripts/scan-secrets.mjs`) and the owner's export check apply this policy through `scripts/lib/policy.mjs`, and both fail closed: an unknown or denied file stops verification and is never skipped.

## Allowed

- Source and configuration text in the listed types: TypeScript and JavaScript, Python, PowerShell, C, C++, CUDA, CMake, Java, C#, SQL, Cypher, JSON, YAML, TOML, Markdown and similar. Each is scanned in full.
- Lockfiles (`package-lock.json`, `uv.lock` and similar). They are scanned for credential patterns only, because registry URLs and hashes are expected in them.
- Small synthetic text fixtures. Each is produced by a committed generator with a recorded seed, listed in the sample's `provenance.json`, and checked by regeneration. Proposed caps, which the owner has yet to confirm: 256 KiB per fixture file and 2 MiB per sample.
- Binary files listed in `scripts/scan-allowlist.json` (`binaryFiles`) by exact path **and SHA-256**. An entry applies only while the hash matches and the file really is binary. It never covers an environment or mobile-configuration file, and credential patterns still run over its bytes. The list is empty today.

## Denied

- Any file containing a NUL byte, unless it is allowlisted by exact path.
- Executables, libraries and object files.
- Archives and packages, including `.jar` and wrapper jars.
- Game-engine assets, 3D models, images, audio and video.
- Notebooks, office documents and PDFs.
- Databases and binary data formats.
- Key stores, certificates and private keys.
- Git LFS pointers.
- Environment files (`.env`; `.env.example` is allowed and scanned).
- Mobile client configuration files (`google-services.json`, `GoogleService-Info.plist`).
- Build and cache output (`build/`, `out/`, `bin/`, `obj/`, `__pycache__/`, `.venv/`, `node_modules/` and similar). It never appears in an export.

## Data

No third-party or research datasets, no real personal names (invented names only), and no clinical data.
