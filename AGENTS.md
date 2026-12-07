<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

- Encode video variants within browser event handlers using dynamically imported Mediabunny, falling back to a single-threaded app-hosted FFmpeg WASM worker when native browser encoding is unavailable; the hosted server cannot run native encoders.
- Persist separately encoded MP4 variants through the existing owner/admin upload endpoint and verify MP4 dimensions before accepting them; selected resolutions must never silently serve the original.
- Build all feed/search/bookmark quality options from persisted qualityFiles, not theoretical presets; every advertised quality must have a saved file.
- Restore player quality preferences only when a saved stream exists for that video; otherwise explicitly select Auto so the label matches playback.
- Keep original-upload and quality-generation failures distinct in the upload queue; retry quality-only failures against the saved media after refreshing persisted variants to avoid duplicate originals.
- Invoke the legacy API and uploads handlers through `createServerOnlyFn`, because TanStack route modules are also included in the client route graph and must not pull server-only code into browser bundles.
- Keep HLS manifest and segment delivery in a dedicated server route; validate stored keys and route private assets through the upload signer so each playlist segment remains accessible.
- Route self-profile updates must use the authenticated user ID and an explicit profile-field allowlist, never a caller-supplied target ID.
- Treat `public.app_state` as server-only; grant access only to `service_role` because its snapshot contains private account and payout records.
- Authenticate protected legacy API paths before hydrating `app_state`; keep anonymous access limited to explicit, sanitized public routes.
- Keep storage signing tokens server-side and proxy byte-range responses through visibility-checked `/uploads` delivery.
- Do not trust client-reported watch time for creator rewards; qualify playback only through server-timed watch sessions.
- Validate HLS segment signatures before saving uploaded segments; extension-based MIME selection is not sufficient.
