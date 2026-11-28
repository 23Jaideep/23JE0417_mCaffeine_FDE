import type { NextRequest } from "next/server";
import type { User } from "@/lib/auth";
export function logError(message: string, error: unknown, request?: NextRequest, user?: User | null) {
  const entry = { timestamp: new Date().toISOString(), level: "error", message, path: request?.nextUrl.pathname ?? "unknown", user_id: user?.id ?? null, error: error instanceof Error ? error.message : String(error) };
  console.error(JSON.stringify(entry));
}
export function logInfo(message: string, request?: NextRequest, user?: User | null) {
  console.info(JSON.stringify({ timestamp: new Date().toISOString(), level: "info", message, path: request?.nextUrl.pathname ?? "unknown", user_id: user?.id ?? null }));
}
