# PEP Brands — Purchase Order Approval

**Admission Number: 23JE0417 / Name: Jaideep Kaur**

**Live URL:** `<LIVE_VERCEL_URL>` (replace after deployment)

A Next.js 16 App Router + TypeScript purchase-order workflow using PostgreSQL on Supabase, private Supabase Storage, cookie sessions, PDF text extraction, server-side validation, and role-based approval.

## Demo logins

| Username | Password | Role |
|---|---|---|
| creator1 | Creator@123 | Creator |
| creator2 | Creator@123 | Creator |
| approver1 | Approver@123 | Approver |
| lead1 | Lead@123 | Creator + approver (cannot approve own PO) |

Change demo passwords before any public deployment.

## Part 1 — implementation levels

- **L1: Done** — authenticated PO creation/editing, creator ownership, submission, row-locked approve/reject, append-only action history, signed private PDF URLs, and role-aware access.
- **L2: Done** — PDF text-layer extraction, editable prefill, readability gate, header/line-item parsing, and arithmetic checks before submission.
- **OCR: Not attempted** — scanned PDFs are sent to manual entry; no OCR result is fabricated.

## Local setup

1. Install Node.js 20+ and PostgreSQL/Supabase credentials.
2. Copy `.env.example` to `.env.local` and fill the five values locally.
3. Run `npm install`.
4. Execute `supabase/schema.sql` in the Supabase SQL editor.
5. Create a **private** Storage bucket named `po-pdfs`.
6. Run `npm run seed`.
7. Run `npm run dev`, then open `http://localhost:3000`.

```bash
npm run seed
npm run test
npm run build
```

`DATABASE_URL` should be a Supabase PostgreSQL pooler connection string with SSL enabled. Never commit `.env.local`, service-role keys, JWT secrets, or cookie jars.

## Architecture

```mermaid
flowchart TD
  B[Browser / Next.js page] --> R[App Router API route]
  R --> A[jose cookie authentication + role check]
  A --> S[Supabase Storage REST: private PDF]
  A --> D[(Supabase PostgreSQL via pg Pool)]
  D --> R
  S --> R
  R --> B
```

### Request journey

1. Browser sends a same-origin request with the HTTP-only `session` cookie.
2. Route calls `requireUser()` and checks creator/approver role.
3. For PDF reads, shared access policy in `src/lib/access.ts` verifies creator ownership or approver visibility; the route creates a short-lived signed URL.
4. PO mutations run parameterized SQL. Submission and decisions use a transaction and `SELECT ... FOR UPDATE` to serialize competing requests.
5. Route returns JSON with a friendly error and status; detailed errors are logged server-side with ISO timestamp, level, path, and user ID.

## PDF extraction and validation

`POST /api/pos/extract-upload` accepts a creator-uploaded file for extraction only; it stores nothing. It enforces 5 MB and `%PDF-` checks, then `pdf-parse` extracts text while retaining line breaks.

A PDF is considered unreadable when extracted text is under 40 characters, fewer than 85% of characters belong to `[A-Za-z0-9 .,:₹/-]`, or none of `purchase order`, `total`, `qty`, or `po` appears. The API then returns `readable: false`, the manual-entry message, and `extraction_method: manual`; it does not prefill garbage. A readable document returns editable header and line-item suggestions, `text_layer`, validation checks, and a text preview. The form uploads the PDF against the saved draft using `/api/pos/:id/pdf`.

Money is represented as integer paise. `parseMoney` accepts Indian grouping and common currency prefixes. `parseDate` accepts day-month-year forms and emits ISO dates. Quantity × unit price is compared with the supplied line total, and the sum of line totals is compared with the PO total; both comparisons allow at most ₹1 difference. No line items creates the visible warning `Line items not checked`, not a silent pass. Submission reloads all stored fields inside its transaction and re-runs validation on the server. Drafts can be saved with arithmetic errors so the creator can correct them; invalid drafts cannot be submitted.

### OCR extension (future)

For scanned PDFs, render each page to an image, run Tesseract, and feed the recognized text into the same parser and validation functions. OCR commonly confuses `0/O` and `1/l`; quantity × unit price and PO-total arithmetic checks help surface those errors for human correction. OCR is not currently enabled.

### PDF fixture acceptance expectations

The supplied task specification defines these regression expectations; the ZIP uploaded for this implementation did not contain the four sample PDFs, so these outcomes still need to be run against the original fixtures:

| Fixture | Expected result |
|---|---|
| `sample_1` | `PO-2026-001`, `2026-11-15`, `ABC Industries`, five line items, total ₹2,54,200; arithmetic passes |
| `sample_2` | `PO-2026-003`, `2026-11-20`, `XYZ Cosmetics LLP`; line sum ₹1,24,500 vs PO total ₹1,42,500 is flagged but remains loadable; submit is blocked |
| `sample_3` | Same PO number as sample 1; duplicate message `This PO number already exists` when sample 1 is already saved |
| `sample_4` | Readability gate returns manual-entry message; no extracted garbage is prefixed |

## HTTP status and permission choices

- **401** — no valid session. Protected APIs require a verified signed cookie (`src/lib/auth.ts`).
- **403** — authenticated user lacks the required role, or an approver attempts to decide their own PO (`src/app/api/pos/[id]/decision/route.ts`).
- **404** — PO/PDF is missing or the caller is not allowed to see it. This intentionally avoids disclosing another creator's PO existence (`src/lib/access.ts`, detail/PDF/extract routes).
- **409** — duplicate PO number, repeat decision, or edit/submit in an invalid workflow state. Database unique violation `23505` maps to a generic duplicate message.
- **400** — malformed input, missing rejection reason, invalid PDF, or failed submit validation with field-level errors.

## Key decisions

- Next.js App Router and TypeScript keep UI and API routes in one deployable app.
- `pg` provides explicit SQL transactions, row locks, and parameterized queries.
- `jose` signs/verifies the HTTP-only JWT cookie; `bcryptjs` verifies password hashes.
- Supabase Storage is accessed through its REST API with a service-role key kept server-side; the bucket remains private.
- `pdf-parse` is used for text-layer extraction. OCR is deliberately out of scope for this level.
- No UI/component framework or external template was added beyond the create-next-app baseline; the interface uses simple React and CSS.

## Known limitations / next steps

- OCR and multi-page scanned-document handling are not implemented.
- Extraction uses heuristics and needs regression fixtures for each vendor's PDF layout.
- The demo seed PDF is a minimal placeholder, not a real purchase order.
- Add rate limiting, password reset, production password policy, audit-log retention, malware scanning, and stricter file lifecycle cleanup before real business use.
- Run the permission script with a live submitted-PDF fixture for concurrency checks.

## Monday Approve failing — debug runbook

1. Open `/api/health`. Database failure must return **503**; storage status is reported separately when configured.
2. Inspect Vercel → Project → Logs for the request path, timestamp, and user ID. The app does not return stack traces to users.
3. Verify all five environment variables are present in the correct Vercel environment; redeploy after changes.
4. Check Supabase database connectivity, pooler URL/SSL, schema, and private bucket access.
5. Interpret the status: **409** usually means the PO is no longer `SUBMITTED` or the request is a duplicate; **5xx** means infrastructure or unexpected server failure. Check server logs before retrying a decision.

## Vercel deployment checklist

- Add `DATABASE_URL`, `JWT_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_STORAGE_BUCKET` in Vercel.
- Run `supabase/schema.sql` in Supabase SQL editor.
- Create the private `po-pdfs` bucket.
- Run the seed script against the intended database from a trusted local environment.
- Confirm `pdf-parse` works in Vercel's Node.js serverless runtime. If bundling fails, import `pdf-parse/lib/pdf-parse.js` and add `serverExternalPackages: ["pdf-parse"]` in `next.config.ts`.
- Use the Supabase pooler connection string with SSL; do not expose the service-role key to browser code.
- Set `BASE_URL` and run `scripts/verify-rules.sh` against the live URL. The script creates a draft, uploads a minimal PDF, submits it, tests edit-after-submit, approves it, and verifies a repeated approval returns 409.

## Exporting the AI session

Use the ChatGPT conversation menu to export/share the conversation or copy the relevant code blocks into the project handover. Before sharing, remove credentials, `.env.local`, cookie files, private URLs, and any personal or customer data. Do not include the original credential-bearing archive in a public repository.

## AI usage note

AI assistance was used to review the existing code, identify implementation gaps, and help draft/refine validation, extraction, permission, testing, and documentation changes. The developer remains responsible for reviewing generated code, running tests, verifying PDF fixtures, and securing production credentials.

## Suggested commit order

```bash
git add supabase/schema.sql src/lib/po-validation.ts src/lib/pdf-readability.ts src/lib/pdf-extract.ts
git commit -m "feat: add PO schema and server-side validation"

git add src/lib/access.ts src/lib/logger.ts src/app/api/auth src/app/api/health
git commit -m "feat: centralize access policy and structured logging"

git add src/app/api/pos/route.ts 'src/app/api/pos/[id]/route.ts' 'src/app/api/pos/[id]/submit/route.ts' 'src/app/api/pos/[id]/decision/route.ts'
git commit -m "fix: secure PO workflow transactions and validation"

git add src/app/api/pos/extract-upload 'src/app/api/pos/[id]/extract/route.ts' 'src/app/api/pos/[id]/pdf/route.ts' src/lib/storage.ts
git commit -m "feat: extract PDF text and manage private PO files"

git add src/app/page.tsx src/app/globals.css
git commit -m "feat: improve PO form, extraction review, and approvals"

git add scripts/seed.ts tests scripts/verify-rules.sh vitest.config.ts package.json
git commit -m "test: seed demo workflow and add validation and permission checks"

git add .gitignore .env.example next.config.ts README.md
git commit -m "docs: add deployment guide and repository hygiene"
```

If `cookies.txt` was previously tracked, remove it from the index (the local file is retained):

```bash
git rm --cached cookies.txt
```
