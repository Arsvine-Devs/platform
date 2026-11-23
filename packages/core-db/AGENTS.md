# Core DB package scope

- Own Content PostgreSQL queries and transactions. Keep HTTP, OAuth verification, and UI at their service boundaries.
- Preserve working drafts, published copies, actor attribution, revision checks, and atomic idempotency.
- Keep SQL queries aligned with the Content database baseline under `migrations/core/`.
- Never log database credentials or full content bodies.
