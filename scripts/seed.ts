
import { loadEnvConfig } from "@next/env";

// Load variables from .env.local
loadEnvConfig(process.cwd());

import bcrypt from "bcryptjs";

async function seedUsers() {
  // Import database only AFTER loading environment variables
  const { db } = await import("../src/lib/db");

  const users = [
    {
      username: "creator1",
      password: "Creator@123",
      is_creator: true,
      is_approver: false,
    },
    {
      username: "creator2",
      password: "Creator@123",
      is_creator: true,
      is_approver: false,
    },
    {
      username: "approver1",
      password: "Approver@123",
      is_creator: false,
      is_approver: true,
    },
    {
      username: "lead1",
      password: "Lead@123",
      is_creator: true,
      is_approver: true,
    },
  ];

  try {
    for (const user of users) {
      const passwordHash = await bcrypt.hash(user.password, 12);

      await db.query(
        `INSERT INTO users
          (username, password_hash, is_creator, is_approver)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (username)
         DO UPDATE SET
           password_hash = EXCLUDED.password_hash,
           is_creator = EXCLUDED.is_creator,
           is_approver = EXCLUDED.is_approver`,
        [
          user.username,
          passwordHash,
          user.is_creator,
          user.is_approver,
        ]
      );

      console.log(`Created/updated user: ${user.username}`);
    }

    console.log("All users seeded successfully.");
  } catch (error) {
    console.error("Seeding failed:", error);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}

seedUsers();
