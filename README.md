
# PEP Brands – PO Approval Tool

Admission Number: 23JE0417
Name: Jaideep Kaur

## Project Overview


# PEP Brands — Purchase Order Approval Tool

A web application for creating, submitting, reviewing and approving purchase orders.

## Tech Stack

- Next.js with TypeScript
- Supabase PostgreSQL
- Supabase private Storage
- Node.js PostgreSQL driver (`pg`)
- bcryptjs for password hashing
- jose for JWT session management
- pdf-parse for PDF text extraction
- Vercel for deployment

## Features

### Authentication and roles
- Password hashing with bcrypt.
- JWT-based sessions stored in HTTP-only cookies.
- Creator and approver permissions.
- Server-side authentication and authorization checks.

### Purchase orders
- Create purchase orders with multiple line items.
- Store money as integer paise.
- Validate quantities, unit prices and PO totals.
- Prevent duplicate PO numbers.
- Edit draft and rejected POs.

### Approval workflow
- Draft → Submitted → Approved or Rejected.
- Rejected POs can be edited and resubmitted.
- Creators cannot approve their own POs.
- Database transactions and row locking protect status changes.
- Action history is append-only.

### PDF handling
- Private Supabase Storage bucket.
- Maximum upload size: 5 MB.
- PDF file signature validation.
- Temporary signed URLs for viewing.
- Readable PDF text extraction with manual fallback.

## Demo Accounts

| Username | Password | Role |
|---|---|---|
| creator1 | Creator@123 | Creator |
| creator2 | Creator@123 | Creator |
| approver1 | Approver@123 | Approver |
| lead1 | Lead@123 | Creator + Approver |

These are demonstration credentials. Change them before any real use.

## Local Setup

1. Install dependencies:

   `npm install`

2. Create `.env.local` using `.env.example` as a reference.

3. Configure the Supabase database and run `supabase/schema.sql`.

4. Create a private Supabase Storage bucket named `po-pdfs`.

5. Seed demo users:

   `npx tsx scripts/seed.ts`

6. Start the application:

   `npm run dev`

7. Open http://localhost:3000.

## Workflow

1. Log in as a creator.
2. Create a PO with line items.
3. Upload its PDF.
4. Review the PDF extraction preview, if available.
5. Submit the PO.
6. Log in as an approver.
7. Open the submitted PO and approve or reject it.
8. If rejected, log back in as the creator, edit it and resubmit.
9. Review the action history.

## Important Limitations

- PDF text extraction uses basic text parsing and pattern matching.
- Scanned PDFs require manual data entry; OCR is not implemented.
- Extracted suggestions must be reviewed by the user.
- This is an assignment MVP, not a production financial approval system.

## Security Notes

- Database credentials and the Supabase service-role key must remain server-side.
- The PDF bucket must remain private.
- Session cookies are HTTP-only.
- API endpoints enforce authentication and role checks.
- PO status transitions and action logging use database transactions.
