import { NextRequest, NextResponse } from "next/server";
import { User } from "@prisma/client";
import prisma from "@/lib/prisma";
import { verifyToken, AuthTokenPayload } from "./jwt";

export type AuthCheckResult =
  | { ok: true; user: User }
  | { ok: false; response: NextResponse };

/**
 * Retrieves the authenticated user from the request, verifying the JWT token
 * signature, expiry, tokenVersion, and loading the current database user record.
 * Compatible with both NextRequest and standard Request.
 */
export async function getAuthUser(req: Request | NextRequest) {
  let token: string | undefined;

  // Try parsing cookies from NextRequest
  if (req instanceof NextRequest) {
    token = req.cookies.get("token")?.value;
  }

  // Fallback to cookie header parsing (standard Request)
  if (!token) {
    const cookieHeader = req.headers.get("cookie") || "";
    const match = cookieHeader.match(/(?:^|;)\s*token\s*=\s*([^;]+)/);
    token = match ? decodeURIComponent(match[1]) : undefined;
  }

  if (!token) {
    return null;
  }

  let decoded: AuthTokenPayload;

  try {
    decoded = verifyToken(token);
  } catch {
    return null;
  }

  if (!decoded?.id) {
    return null;
  }

  // Always load the current user record from PostgreSQL so role and tokenVersion
  // reflect live database state rather than trusting stale JWT claims alone.
  const user = await prisma.user.findUnique({
    where: { id: decoded.id },
  });

  if (!user) {
    return null;
  }

  // Check if token version matches (for invalidating old sessions via logout-all)
  if (user.tokenVersion !== (decoded.tokenVersion ?? 0)) {
    return null;
  }

  return user;
}

/**
 * Retrieves the authenticated user and ensures their current database role is ADMIN.
 * Compatible with both NextRequest and standard Request.
 */
export async function getAuthenticatedAdmin(req: Request | NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") {
    return null;
  }
  return user;
}

/**
 * Enforces authentication and returns HTTP 401 when unauthenticated.
 */
export async function requireAuth(
  req: Request | NextRequest
): Promise<AuthCheckResult> {
  const user = await getAuthUser(req);
  if (!user) {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, message: "Unauthorized" },
        { status: 401 }
      ),
    };
  }
  return { ok: true, user };
}

/**
 * Enforces database-backed ADMIN role authorization:
 * - HTTP 401 when unauthenticated, tampered, expired, or revoked
 * - HTTP 403 when authenticated without ADMIN role in the database
 */
export async function requireAdmin(
  req: Request | NextRequest
): Promise<AuthCheckResult> {
  const auth = await requireAuth(req);
  if (!auth.ok) {
    return auth;
  }
  if (auth.user.role !== "ADMIN") {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, message: "Admin access required" },
        { status: 403 }
      ),
    };
  }
  return auth;
}