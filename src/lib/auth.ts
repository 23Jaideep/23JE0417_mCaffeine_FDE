
import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import { NextResponse } from "next/server";

export type User = {
  id: number;
  username: string;
  is_creator: boolean;
  is_approver: boolean;
};

function getSecret() {
  const value = process.env.JWT_SECRET;

  if (!value || value.length < 32) {
    throw new Error("JWT_SECRET must be at least 32 characters");
  }

  return new TextEncoder().encode(value);
}

// Creates a signed JWT and stores it in an HTTP-only cookie.
export async function createSession(user: User) {
  const token = await new SignJWT({
    id: user.id,
    username: user.username,
    is_creator: user.is_creator,
    is_approver: user.is_approver,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("8h")
    .sign(getSecret());

  const cookieStore = await cookies();

  cookieStore.set("session", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 8 * 60 * 60,
  });
}

// Reads and verifies the current login session.
export async function getCurrentUser(): Promise<User | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get("session")?.value;

  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, getSecret());

    return {
      id: Number(payload.id),
      username: String(payload.username),
      is_creator: Boolean(payload.is_creator),
      is_approver: Boolean(payload.is_approver),
    };
  } catch {
    return null;
  }
}

// Central authentication check for protected API routes.
export async function requireUser() {
  const user = await getCurrentUser();

  if (!user) {
    return {
      user: null,
      response: NextResponse.json(
        { error: "Authentication required" },
        { status: 401 }
      ),
    };
  }

  return { user, response: null };
}

// Central role checks.
export function requireCreator(user: User) {
  return user.is_creator;
}

export function requireApprover(user: User) {
  return user.is_approver;
}
