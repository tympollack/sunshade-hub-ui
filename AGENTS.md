# Agent Guide — SunShade Hub UI

These rules apply to human contributors and AI agents working in `sunshade-hub-ui`.

## Git and review scope

- Target `staging` for normal pull requests (never commit directly to `master` or `staging`).
- Never commit secrets, tokens, API keys, or real credential values.
- Never hardcode local operating system paths; use workspace-relative POSIX paths.

## Database & Supabase invariants

- Schema changes belong in `sunshade-db-platform/supabase/migrations/` unless explicitly part of Hub's migration workflow (`db-migrate.yml`).
- Always inspect `{ error }` on Supabase queries, mutations, and auth calls.
- Never expose `SUPABASE_SERVICE_ROLE_KEY` to client components or browser bundles.

## Definition of Done (before moving UI-touching work to `in_review`)

- [ ] `npm run lint:filesize` passes
- [ ] `npx tsc --noEmit` passes in `apps/next` with zero errors
- [ ] `npm test` passes in `apps/next`
- [ ] `npm run build` succeeds in `apps/next`
- [ ] `npm run dod:ui` passes against a local production build

### Running `npm run dod:ui`

`npm run dod:ui` runs `scripts/dod-ui.mjs`, which builds `apps/next` (unless `--skip-build` is passed), boots a local server on port `3105`, and invokes `@digitalcanopy/ui/audit` (`sunshade-ui-audit`) across `/login`, `/claim`, `/forgot-password`, `/reset-password`, `/verify`, and `/live` at mobile (`375x667`) and desktop (`1280x800`) viewports.

```bash
npm run dod:ui
```

Pass `--url http://localhost:3000` to audit an already-running local server, or `--skip-build` to reuse an existing `.next` build. CI enforces this gate on pushes and pull requests to `staging` and `master` in `.github/workflows/ci.yml`.
