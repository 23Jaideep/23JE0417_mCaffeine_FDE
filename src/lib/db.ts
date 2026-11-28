
import { Pool } from "pg";

// Reuse one connection pool instead of creating
// a new database connection for every request.
const globalForPg = globalThis as typeof globalThis & {
  pgPool?: Pool;
};

export const db =
  globalForPg.pgPool ??
  new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 2,
  });

if (process.env.NODE_ENV !== "production") {
  globalForPg.pgPool = db;
}
