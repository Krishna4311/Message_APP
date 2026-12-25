# MESSAGE_GRID development policy

- Build for exactly two approved members, one enduring browser conversation, multiple devices, and zero recurring charges. Preserve historical messages and keys.
- Read `docs/PRD.md` and relevant architecture, security and operations documents before changing a subsystem. Check the branch and working diff. Preserve user edits.
- Follow the PRD architecture unless a verified blocker justifies a recorded decision. Use synthetic fixtures, clear types, small modules, durable authorization and browser-side encryption.
- Run relevant lint, type, integration, security, build and browser checks. Record actual outcomes and unresolved requirements in `IMPLEMENTATION_LOG.md`.
- Production deployment, writes, migrations, account creation, paid services, secret rotation, history deletion and Git pushes require explicit owner authorization. Local disposable tests are authorized.
- Keep credentials, real conversation data, database dumps and push endpoints out of logs, fixtures, screenshots, Git and chat. Preserve the original deployment until verified replacement and authorized retirement.
- Document behavior changes, migration/rollback procedures and important invariants. Production release requires the PRD's P0, backup/restore, authorization and real-device gates.
