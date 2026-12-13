# MediApprove — Database-Backed Role-Based Access Control (RBAC)

## 1. Overview
MediApprove uses PostgreSQL-backed Role-Based Access Control (`Role.ADMIN` and `Role.USER`) enforced at both Next.js Edge middleware and server-side API route handlers. Email-domain-based privilege assignment (`@mediapprove.com`) has been removed from public registration.

## 2. Database Schema & Persistence
- **Schema (`prisma/schema.prisma`):**
  - `enum Role { ADMIN USER }`
  - `User.role Role @default(USER)` (mapped to table `"Admin"`).
  - `User.tokenVersion Int @default(0)` for global session revocation (`POST /api/auth/logout-all`).
- **Database Changes:** No new migration file was required because `prisma/schema.prisma` already defines `Role { ADMIN, USER }` with `@default(USER)`, and `@prisma/client` generates `Role.ADMIN` and `Role.USER`.

## 3. Authentication & Authorization Flow
1. **Public Registration (`POST /api/auth/signup`):**
   - Always assigns `Role.USER` regardless of email domain (e.g., `@mediapprove.com` receives `USER`).
   - Rejects payloads containing a client-supplied `role` field with `HTTP 403 Forbidden`.
2. **Login (`POST /api/auth/login`):**
   - Verifies email (case-insensitive) and bcrypt password hash.
   - Signs an `HS256` JWT (`expiresIn: "1d"`) containing `{ id, email, role, tokenVersion }` in an `HttpOnly`, `SameSite=Lax` cookie named `token`.
3. **Middleware Pre-Check (`middleware.ts`):**
   - Protects `/api/medicines/:path*`, `/api/dashboard/:path*`, `/api/notifications/:path*`, `/api/audit-logs/:path*`, `/api/ai/:path*`, `/api/dev/:path*`, `/api/profile/:path*`, and `/api/auth/logout-all`.
   - Verifies `HS256` JWT signature and `exp` via Web Crypto (`crypto.subtle`) and enforces `ADMIN` role on admin-only paths (`401` unauthenticated/invalid token, `403` non-admin).
4. **Authoritative Database-Backed Route Enforcement (`lib/auth.ts`):**
   - `getAuthUser(req)` verifies JWT signature (`HS256`), expiry, `id`, `email`, `role`, loads the live `User` row from PostgreSQL, and checks `user.tokenVersion === (decoded.tokenVersion ?? 0)`.
   - `requireAuth(req)` returns `401 Unauthorized` when unauthenticated.
   - `requireAdmin(req)` returns `401 Unauthorized` when unauthenticated, and `403 Forbidden` when the live database `user.role !== "ADMIN"`—preventing stale JWT privileges if an admin is demoted in the database.
5. **Privilege Escalation Prevention (`PUT /api/profile`):**
   - Rejects requests attempting to pass `role` or `tokenVersion` with `403 Forbidden` and restricts updates to `name`, `email`, `phone`, and `timeFormat`.

## 4. Route Authorization Matrix

| Route | Auth Requirement | Unauthenticated | Non-Admin (`USER`) | Admin (`ADMIN`) |
| :--- | :--- | :---: | :---: | :---: |
| `POST /api/auth/signup` | Public (`Role.USER` forced; `role` in body rejected) | `200` / `403` (if `role` sent) | — | — |
| `POST /api/auth/login` | Public | `200` / `401` | — | — |
| `POST /api/auth/logout` | Public | `200` | `200` | `200` |
| `POST /api/auth/logout-all` | Authenticated (`USER` or `ADMIN`) | `401` | `200` | `200` |
| `GET /api/dashboard` | Authenticated (`USER` or `ADMIN`) | `401` | `200` | `200` |
| `GET /api/medicines/pending` | Authenticated (`USER` or `ADMIN`) | `401` | `200` | `200` |
| `GET /api/medicines/[id]` | Authenticated (`USER` or `ADMIN`) | `401` | `200` / `404` | `200` / `404` |
| `GET /api/notifications` | Authenticated (`USER` or `ADMIN`) | `401` | `200` | `200` |
| `GET / PUT / DELETE /api/profile` | Authenticated (`PUT` rejects `role` with `403`) | `401` | `200` / `403` | `200` / `403` |
| `GET /api/medicines` | `ADMIN` only (DB-verified) | `401` | `403` | `200` |
| `PATCH /api/medicines/[id]/approve` | `ADMIN` only (DB-verified) | `401` | `403` | `200` / `404` / `409` |
| `PATCH /api/medicines/[id]/reject` | `ADMIN` only (DB-verified) | `401` | `403` | `200` / `404` / `409` |
| `GET /api/audit-logs` | `ADMIN` only (DB-verified) | `401` | `403` | `200` |
| `POST /api/ai/audit` | `ADMIN` only (DB-verified) | `401` | `403` | `200` / `400` |
| `POST /api/dev/sql` | `ADMIN` only (DB-verified) | `401` | `403` | `200` / `400` |

## 5. Architectural Trade-offs
- **Dual-Layer Verification (Edge JWT + DB Lookup on Route Handlers):**
  - *Trade-off:* Checking the live database `User` record in `getAuthUser` adds one indexed primary-key query (`id`) per API request compared to pure stateless JWT verification.
  - *Benefit:* Eliminates stale JWT privilege windows immediately upon role demotion or `logout-all` (`tokenVersion` increment), while Edge `middleware.ts` still rejects unauthenticated/tampered/wrong-role requests before hitting Node route handlers.
- **Strict Public Signup (`Role.USER` Only):**
  - *Trade-off:* Administrators cannot self-register via `/signup`; they must be provisioned via database seeding (`prisma/seed.ts`) or direct administrative DB promotion.
  - *Benefit:* Completely closes domain-spoofing and self-promotion attack vectors.

## 6. Automated Verification
Run `npm test` (`tsx --test tests/rbac.test.ts`) to execute all 6 security tests covering:
1. HTTP `401` on unauthenticated requests across protected routes.
2. HTTP `403` for `USER` accounts on all admin endpoints (with `200` preserved on user endpoints).
3. Legitimate `ADMIN` login, JWT claim verification, and full admin endpoint access.
4. Stale `ADMIN` JWT rejection (`403`) after database role demotion to `USER`.
5. Rejection of self-promotion via `@mediapprove.com` signup, `role` in signup body (`403`), and `role` in `PUT /api/profile` (`403`).
6. HTTP `401` rejection of tampered, wrong-secret, `alg=none`, and expired JWTs.
