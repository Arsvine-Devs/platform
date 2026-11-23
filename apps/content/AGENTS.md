# Content service scope

- Own PostgreSQL authoring, working drafts, publication, visibility, and asset metadata.
- Anonymous requests see published copies. Do not return protected titles, excerpts, tags, bodies or files to anonymous clients.
- Verify Auth JWT issuer, Content audience, client ID, role and scopes for management requests. Protected reads require the exact `content:protected:read` machine grant and the current access group.
- Apply no-store to API responses. Keep ordinary catalog and published media bytes on the static media route.
- Run Content tests and typecheck after changes. Exercise the database integration suite with an isolated PostgreSQL database for changes to transactions or asset materialization.
