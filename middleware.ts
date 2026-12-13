import { NextRequest, NextResponse } from "next/server";

interface EdgeTokenPayload {
  id?: string;
  email?: string;
  role?: string;
  exp?: number;
}

function base64UrlToUint8Array(base64Url: string): Uint8Array {
  const base64 = base64Url.replace(/-/g, "+").replace(/_/g, "/");
  const pad = base64.length % 4 === 0 ? "" : "=".repeat(4 - (base64.length % 4));
  const binary = atob(base64 + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function verifyJwtEdge(token: string, secret: string): Promise<EdgeTokenPayload> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("Invalid JWT format");
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  const headerJson = new TextDecoder().decode(base64UrlToUint8Array(headerB64));
  const header = JSON.parse(headerJson) as { alg?: string };
  if (header.alg !== "HS256") {
    throw new Error("Unsupported JWT algorithm");
  }

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );

  const signatureBytes = base64UrlToUint8Array(signatureB64);
  const signingInput = encoder.encode(`${headerB64}.${payloadB64}`);
  const isValid = await crypto.subtle.verify(
    "HMAC",
    key,
    signatureBytes.buffer as ArrayBuffer,
    signingInput
  );

  if (!isValid) {
    throw new Error("Invalid JWT signature");
  }

  const payloadJson = new TextDecoder().decode(base64UrlToUint8Array(payloadB64));
  const payload = JSON.parse(payloadJson) as EdgeTokenPayload;

  if (typeof payload.exp === "number" && Date.now() >= payload.exp * 1000) {
    throw new Error("Token expired");
  }

  return payload;
}

export async function middleware(req: NextRequest) {
  const token = req.cookies.get("token")?.value;

  if (!token) {
    return NextResponse.json(
      {
        success: false,
        message: "Unauthorized",
      },
      { status: 401 }
    );
  }

  const secret = process.env.JWT_SECRET;
  if (!secret) {
    return NextResponse.json(
      {
        success: false,
        message: "Authentication secret not configured",
      },
      { status: 500 }
    );
  }

  try {
    const decoded = await verifyJwtEdge(token, secret);

    if (
      !decoded?.id ||
      (decoded.role !== "ADMIN" && decoded.role !== "USER")
    ) {
      return NextResponse.json(
        {
          success: false,
          message: "Unauthorized",
        },
        { status: 401 }
      );
    }

    // Check for admin-only endpoints:
    // - GET /api/medicines (the admin review list query)
    // - /api/medicines/[id]/approve
    // - /api/medicines/[id]/reject
    // - /api/audit-logs
    // - /api/ai/audit
    // - /api/dev/sql
    const path = req.nextUrl.pathname;
    const isAdminOnlyRoute =
      (path === "/api/medicines" && req.method === "GET") ||
      path.endsWith("/approve") ||
      path.endsWith("/reject") ||
      path === "/api/audit-logs" ||
      path.startsWith("/api/audit-logs/") ||
      path === "/api/ai/audit" ||
      path.startsWith("/api/ai/") ||
      path === "/api/dev/sql" ||
      path.startsWith("/api/dev/");

    if (isAdminOnlyRoute && decoded.role !== "ADMIN") {
      return NextResponse.json(
        {
          success: false,
          message: "Admin access required",
        },
        { status: 403 }
      );
    }

    return NextResponse.next();
  } catch {
    return NextResponse.json(
      {
        success: false,
        message: "Invalid or expired authentication token",
      },
      { status: 401 }
    );
  }
}

export const config = {
  matcher: [
    "/api/medicines/:path*",
    "/api/dashboard/:path*",
    "/api/notifications/:path*",
    "/api/audit-logs/:path*",
    "/api/ai/:path*",
    "/api/dev/:path*",
    "/api/profile/:path*",
    "/api/auth/logout-all",
  ],
};