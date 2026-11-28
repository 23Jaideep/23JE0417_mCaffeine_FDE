
# PEP Brands – PO Approval Tool

Admission Number: 23JE0417
Name: Jaideep Kaur

## Project Overview

A Purchase Order Approval Tool for managing
purchase orders and their approval workflow.

## Technology Stack

- Next.js
- TypeScript
- Supabase PostgreSQL
- Node.js
- Vercel
- GitHub

## Current Implementation

Phase 0:
- Next.js application initialized.
- Supabase PostgreSQL connection established.
- Database-backed health endpoint implemented.
- Application deployed on Vercel.

## Environment Variables

Create a `.env.local` file using `.env.example`.

Required:
- DATABASE_URL

Never commit actual credentials.

## Run Locally

```bash
npm install
npm run dev
```

Application: http://localhost:3000

Health: http://localhost:3000/api/health

## Deployment

Live URL: https://pep-po-approvalvercelapp.vercel.app/

## Future Implementation

- User authentication and authorization.
- Purchase order management.
- Approval and rejection workflow.
- PDF upload and text extraction.
- Action history and audit logging.
