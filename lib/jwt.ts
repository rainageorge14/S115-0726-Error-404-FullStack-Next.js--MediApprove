import jwt, { JwtPayload } from "jsonwebtoken";

export type UserRole = "ADMIN" | "USER";

export interface AuthTokenPayload extends JwtPayload {
  id: string;
  email: string;
  role: UserRole;
  tokenVersion?: number;
}

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("JWT_SECRET is not configured");
  }
  return secret;
}

export function generateToken(payload: {
  id: string;
  email: string;
  role: UserRole;
  tokenVersion?: number;
}) {
  return jwt.sign(payload, getJwtSecret(), {
    algorithm: "HS256",
    expiresIn: "1d",
  });
}

export function verifyToken(token: string): AuthTokenPayload {
  const decoded = jwt.verify(token, getJwtSecret(), {
    algorithms: ["HS256"],
  });
  if (typeof decoded === "string" || !decoded) {
    throw new Error("Invalid token payload format");
  }
  if (
    typeof decoded.id !== "string" ||
    !decoded.id ||
    typeof decoded.email !== "string" ||
    (decoded.role !== "ADMIN" && decoded.role !== "USER")
  ) {
    throw new Error("Invalid token claims");
  }
  return decoded as AuthTokenPayload;
}