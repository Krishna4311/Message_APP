# MESSAGE_GRID

A private browser messenger for two participants, one permanent conversation and multiple devices. The production refactor targets free static hosting with Supabase Auth, PostgreSQL, Realtime, private voice storage and browser-side encryption.

This branch contains local Phase 0 preservation and security work. The original production runtime remains on the previous deployment while the owner authorizes recovery and verifies backups. The full replacement and its release gates are tracked in [IMPLEMENTATION_LOG.md](IMPLEMENTATION_LOG.md).

## Development context

- [Product requirements](docs/PRD.md)
- [Architecture](docs/architecture.md)
- [Security model](docs/security.md)
- [Visual design plan](docs/design.md)
- [Owner recovery procedure](docs/recovery.md)
- Original legacy source baseline: `95fc0d8e1fdac47ccbd2d3712866cef40424888d`.

## Local risk-gate tests

Use Node.js 24 LTS and npm. Install pinned packages from the lockfile with `npm ci`.

```bash
npm run typecheck
npm run test:crypto
npx playwright install chromium
npm run test:browser
npm run typecheck:push
npm run test:push
```

Browser tests open a local server with synthetic cryptographic test data. The Deno push test uses synthetic keys and builds encrypted requests without sending them. See implementation log for actual test evidence and pending device/hosted checks.

## Character skin textures (required for builds)

Because this is a public repository, the `skins/` directory is intentionally excluded via `.gitignore`. Before running `npm run dev` or `npm run build`, place two **64×64 slim-arm (Alex-model) Minecraft skin PNG** files in `skins/`:

```text
skins/
  asura4311.png   # Slot A character (desktop left companion & mobile left head)
  3.png           # Slot B character (desktop right companion & mobile right head)
```

To use different filenames, update the `--skin-texture` and `--head-texture` URLs in [src/features/chat/characters/characters.css](src/features/chat/characters/characters.css) and [src/features/chat/characters/persona-mobile.css](src/features/chat/characters/persona-mobile.css).

## Operational boundaries

The PRD requires verification of a full encrypted legacy backup and recovery key, confirmation of the intended participants, and owner-approved containment before further production migration. Use the local recovery tool in an owner-controlled terminal. No real credentials are required for local risk gates. Do not add data, secrets, or backup archives to Git.

The target free plan must be verified during provisioning. The application must preserve accepted history and safely stop accepting new writes at capacity. Free services can pause or throttle access. Production cutover requires verified migration, authorization checks, actual target device testing and owner approval.
