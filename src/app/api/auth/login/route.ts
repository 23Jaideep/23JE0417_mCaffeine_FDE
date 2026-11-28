
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { createSession } from "@/lib/auth";
import { logError } from "@/lib/logger";

export async function POST(req: NextRequest) {
  try {
    const { username, password } = await req.json();

    if (!username || !password) {
      return NextResponse.json(
        { error: "Username and password are required" },
        { status: 400 }
      );
    }

    // Find the user using a parameterized SQL query.
    const result = await db.query(
      `SELECT id, username, password_hash,
              is_creator, is_approver
       FROM users
       WHERE username = $1`,
      [username]
    );

    const user = result.rows[0];

    // Compare the submitted password with the stored hash.
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return NextResponse.json(
        { error: "Invalid username or password" },
        { status: 401 }
      );
    }

    await createSession(user);

    return NextResponse.json({
      message: "Login successful",
      user: {
        id: user.id,
        username: user.username,
        is_creator: user.is_creator,
        is_approver: user.is_approver,
      },
    });
  } catch (error) {
    logError("Login failed", error, req);

    return NextResponse.json(
      { error: "Unable to log in" },
      { status: 500 }
    );
  }
}
