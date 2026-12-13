import { describe, it, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { NextRequest } from "next/server";
import { Role, MedicineStatus, AuditAction } from "@prisma/client";

const TEST_SECRET = "test-rbac-jwt-secret-key-32-chars-minimum";

interface MockUserRecord {
  id: string;
  name: string;
  email: string;
  password: string;
  role: Role;
  department: string | null;
  phone: string | null;
  timeFormat: string;
  tokenVersion: number;
  resetPasswordToken: string | null;
  resetPasswordExpires: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MockMedicineRecord {
  id: string;
  medicineName: string;
  sku: string;
  formulation: string;
  price: number;
  expiryDate: Date;
  vendor: string;
  status: MedicineStatus;
  approvedBy: string | null;
  approvedAt: Date | null;
  rejectedBy: string | null;
  rejectedAt: Date | null;
  rejectionReason: string | null;
  adminNotes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MockAuditLogRecord {
  id: string;
  adminId: string;
  listingId: string;
  action: AuditAction;
  createdAt: Date;
}

interface MockNotificationRecord {
  id: string;
  title: string;
  message: string;
  isRead: boolean;
  adminId: string;
  createdAt: Date;
}

// In-memory stateful database backing mockPrisma so tests verify full route logic
const store = {
  users: [] as MockUserRecord[],
  medicines: [] as MockMedicineRecord[],
  auditLogs: [] as MockAuditLogRecord[],
  notifications: [] as MockNotificationRecord[],
  seq: 1,
};

function nextId(prefix: string): string {
  store.seq += 1;
  return `${prefix}-${store.seq}`;
}

function matchEmailFilter(
  candidate: string,
  filter: string | { equals: string; mode?: string } | undefined
): boolean {
  if (!filter) return true;
  if (typeof filter === "string") return candidate === filter;
  if (filter.mode === "insensitive") {
    return candidate.toLowerCase() === filter.equals.toLowerCase();
  }
  return candidate === filter.equals;
}

const mockPrisma = {
  user: {
    async findUnique({
      where,
      select,
    }: {
      where: { id?: string; email?: string };
      select?: Record<string, boolean>;
    }) {
      const found = store.users.find(
        (u) =>
          (where.id !== undefined && u.id === where.id) ||
          (where.email !== undefined && u.email === where.email)
      );
      if (!found) return null;
      if (!select) return { ...found };
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(select)) {
        if (v) out[k] = found[k as keyof MockUserRecord];
      }
      return out;
    },
    async findFirst({
      where,
    }: {
      where: {
        email?: string | { equals: string; mode?: string };
        NOT?: { id?: string };
      };
    }) {
      const found = store.users.find((u) => {
        if (where.NOT?.id && u.id === where.NOT.id) return false;
        return matchEmailFilter(u.email, where.email);
      });
      return found ? { ...found } : null;
    },
    async create({
      data,
    }: {
      data: {
        name: string;
        email: string;
        phone?: string | null;
        password: string;
        role?: Role;
      };
    }) {
      const now = new Date();
      const record: MockUserRecord = {
        id: nextId("user"),
        name: data.name,
        email: data.email,
        password: data.password,
        role: data.role ?? Role.USER,
        department: null,
        phone: data.phone ?? null,
        timeFormat: "12h",
        tokenVersion: 0,
        resetPasswordToken: null,
        resetPasswordExpires: null,
        createdAt: now,
        updatedAt: now,
      };
      store.users.push(record);
      return { ...record };
    },
    async update({
      where,
      data,
      select,
    }: {
      where: { id: string };
      data: Record<string, unknown>;
      select?: Record<string, boolean>;
    }) {
      const idx = store.users.findIndex((u) => u.id === where.id);
      if (idx === -1) throw new Error("User not found");
      const current = store.users[idx];
      const updated: MockUserRecord = {
        ...current,
        ...data,
        tokenVersion:
          typeof data.tokenVersion === "object" &&
          data.tokenVersion !== null &&
          "increment" in data.tokenVersion
            ? current.tokenVersion +
              Number((data.tokenVersion as { increment: number }).increment)
            : typeof data.tokenVersion === "number"
              ? data.tokenVersion
              : current.tokenVersion,
        updatedAt: new Date(),
      };
      store.users[idx] = updated;
      if (!select) return { ...updated };
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(select)) {
        if (v) out[k] = updated[k as keyof MockUserRecord];
      }
      return out;
    },
  },
  medicineListing: {
    async findMany({ where }: { where?: { status?: MedicineStatus } } = {}) {
      return store.medicines
        .filter((m) => !where?.status || m.status === where.status)
        .map((m) => ({ ...m }));
    },
    async count({ where }: { where?: { status?: MedicineStatus } } = {}) {
      return store.medicines.filter(
        (m) => !where?.status || m.status === where.status
      ).length;
    },
    async findUnique({ where }: { where: { id: string } }) {
      const found = store.medicines.find((m) => m.id === where.id);
      return found ? { ...found } : null;
    },
    async update({
      where,
      data,
    }: {
      where: { id: string };
      data: Partial<MockMedicineRecord>;
    }) {
      const idx = store.medicines.findIndex((m) => m.id === where.id);
      if (idx === -1) throw new Error("Medicine not found");
      store.medicines[idx] = {
        ...store.medicines[idx],
        ...data,
        updatedAt: new Date(),
      };
      return { ...store.medicines[idx] };
    },
  },
  auditLog: {
    async findMany() {
      return store.auditLogs.map((l) => {
        const admin = store.users.find((u) => u.id === l.adminId);
        const listing = store.medicines.find((m) => m.id === l.listingId);
        return {
          ...l,
          admin: admin
            ? {
                id: admin.id,
                name: admin.name,
                email: admin.email,
                role: admin.role,
              }
            : null,
          listing: listing
            ? {
                id: listing.id,
                medicineName: listing.medicineName,
                sku: listing.sku,
                status: listing.status,
              }
            : null,
        };
      });
    },
    async create({
      data,
    }: {
      data: { adminId: string; listingId: string; action: AuditAction };
    }) {
      const record: MockAuditLogRecord = {
        id: nextId("audit"),
        adminId: data.adminId,
        listingId: data.listingId,
        action: data.action,
        createdAt: new Date(),
      };
      store.auditLogs.push(record);
      return { ...record };
    },
  },
  notification: {
    async findMany({ where }: { where?: { adminId?: string } } = {}) {
      return store.notifications
        .filter((n) => !where?.adminId || n.adminId === where.adminId)
        .map((n) => ({ ...n }));
    },
    async create({
      data,
    }: {
      data: { title: string; message: string; adminId: string };
    }) {
      const record: MockNotificationRecord = {
        id: nextId("notif"),
        title: data.title,
        message: data.message,
        isRead: false,
        adminId: data.adminId,
        createdAt: new Date(),
      };
      store.notifications.push(record);
      return { ...record };
    },
  },
  async $transaction<T>(fn: (tx: never) => Promise<T>): Promise<T> {
    return fn(mockPrisma as never);
  },
  async $queryRawUnsafe() {
    return [
      {
        logId: "audit-1",
        action: "APPROVED",
        logDate: new Date().toISOString(),
        adminName: "Seed Admin",
        adminEmail: "admin-seed@example.com",
        medicineName: "Paracetamol 500mg",
        sku: "MED-001",
        price: 25,
      },
    ];
  },
};

function makeNextRequest(
  urlPath: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
  } = {}
): NextRequest {
  const headers = new Headers();
  if (options.token) {
    headers.set("cookie", `token=${options.token}`);
  }
  if (options.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  return new NextRequest(`http://localhost:3000${urlPath}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

let generateToken: typeof import("../lib/jwt").generateToken;
let hashPassword: typeof import("../lib/hash").hashPassword;
let middleware: typeof import("../middleware").middleware;
let signupPOST: typeof import("../app/api/auth/signup/route").POST;
let loginPOST: typeof import("../app/api/auth/login/route").POST;
let logoutAllPOST: typeof import("../app/api/auth/logout-all/route").POST;
let medicinesGET: typeof import("../app/api/medicines/route").GET;
let pendingMedicinesGET: typeof import("../app/api/medicines/pending/route").GET;
let approvePATCH: typeof import("../app/api/medicines/[id]/approve/route").PATCH;
let rejectPATCH: typeof import("../app/api/medicines/[id]/reject/route").PATCH;
let auditLogsGET: typeof import("../app/api/audit-logs/route").GET;
let aiAuditPOST: typeof import("../app/api/ai/audit/route").POST;
let devSqlPOST: typeof import("../app/api/dev/sql/route").POST;
let dashboardGET: typeof import("../app/api/dashboard/route").GET;
let profileGET: typeof import("../app/api/profile/route").GET;
let profilePUT: typeof import("../app/api/profile/route").PUT;

let adminUser: MockUserRecord;
let standardUser: MockUserRecord;
let adminToken: string;
let userToken: string;

describe("MediApprove Database-Backed RBAC & Auth Security", () => {
  before(async () => {
    process.env.JWT_SECRET = TEST_SECRET;
    (globalThis as unknown as { prisma: typeof mockPrisma }).prisma = mockPrisma;

    ({ generateToken } = await import("../lib/jwt"));
    ({ hashPassword } = await import("../lib/hash"));
    ({ middleware } = await import("../middleware"));
    ({ POST: signupPOST } = await import("../app/api/auth/signup/route"));
    ({ POST: loginPOST } = await import("../app/api/auth/login/route"));
    ({ POST: logoutAllPOST } = await import("../app/api/auth/logout-all/route"));
    ({ GET: medicinesGET } = await import("../app/api/medicines/route"));
    ({ GET: pendingMedicinesGET } = await import("../app/api/medicines/pending/route"));
    ({ PATCH: approvePATCH } = await import("../app/api/medicines/[id]/approve/route"));
    ({ PATCH: rejectPATCH } = await import("../app/api/medicines/[id]/reject/route"));
    ({ GET: auditLogsGET } = await import("../app/api/audit-logs/route"));
    ({ POST: aiAuditPOST } = await import("../app/api/ai/audit/route"));
    ({ POST: devSqlPOST } = await import("../app/api/dev/sql/route"));
    ({ GET: dashboardGET } = await import("../app/api/dashboard/route"));
    ({ GET: profileGET, PUT: profilePUT } = await import("../app/api/profile/route"));
  });

  beforeEach(async () => {
    store.users = [];
    store.medicines = [];
    store.auditLogs = [];
    store.notifications = [];
    store.seq = 1;

    const hashedPassword = await hashPassword("Password123!");
    const now = new Date();

    adminUser = {
      id: "admin-1",
      name: "Legitimate Admin",
      email: "admin-seed@example.com",
      password: hashedPassword,
      role: Role.ADMIN,
      department: "Compliance",
      phone: "+15550001111",
      timeFormat: "12h",
      tokenVersion: 0,
      resetPasswordToken: null,
      resetPasswordExpires: null,
      createdAt: now,
      updatedAt: now,
    };

    standardUser = {
      id: "user-1",
      name: "Standard User",
      email: "staff@mediapprove.com", // Even with @mediapprove.com domain, DB role is USER
      password: hashedPassword,
      role: Role.USER,
      department: null,
      phone: "+15550002222",
      timeFormat: "12h",
      tokenVersion: 0,
      resetPasswordToken: null,
      resetPasswordExpires: null,
      createdAt: now,
      updatedAt: now,
    };

    store.users.push(adminUser, standardUser);

    store.medicines.push(
      {
        id: "med-pending-1",
        medicineName: "Paracetamol 500mg",
        sku: "MED-001",
        formulation: "Tablet",
        price: 25,
        expiryDate: new Date("2028-12-31"),
        vendor: "ABC Pharma",
        status: MedicineStatus.PENDING,
        approvedBy: null,
        approvedAt: null,
        rejectedBy: null,
        rejectedAt: null,
        rejectionReason: null,
        adminNotes: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "med-pending-2",
        medicineName: "Amoxicillin 250mg",
        sku: "MED-002",
        formulation: "Capsule",
        price: 120,
        expiryDate: new Date("2028-10-20"),
        vendor: "XYZ Pharma",
        status: MedicineStatus.PENDING,
        approvedBy: null,
        approvedAt: null,
        rejectedBy: null,
        rejectedAt: null,
        rejectionReason: null,
        adminNotes: null,
        createdAt: now,
        updatedAt: now,
      }
    );

    adminToken = generateToken({
      id: adminUser.id,
      email: adminUser.email,
      role: adminUser.role,
      tokenVersion: adminUser.tokenVersion,
    });

    userToken = generateToken({
      id: standardUser.id,
      email: standardUser.email,
      role: standardUser.role,
      tokenVersion: standardUser.tokenVersion,
    });
  });

  it("1. Unauthenticated users receive HTTP 401 on all protected user & admin routes", async () => {
    const adminChecks = [
      await medicinesGET(makeNextRequest("/api/medicines")),
      await approvePATCH(
        makeNextRequest("/api/medicines/med-pending-1/approve", { method: "PATCH" }),
        { params: Promise.resolve({ id: "med-pending-1" }) }
      ),
      await rejectPATCH(
        makeNextRequest("/api/medicines/med-pending-1/reject", {
          method: "PATCH",
          body: { reason: "Invalid" },
        }),
        { params: Promise.resolve({ id: "med-pending-1" }) }
      ),
      await auditLogsGET(makeNextRequest("/api/audit-logs")),
      await aiAuditPOST(
        makeNextRequest("/api/ai/audit", {
          method: "POST",
          body: { medicineName: "Paracetamol", formulation: "500mg Tablet" },
        })
      ),
      await devSqlPOST(
        makeNextRequest("/api/dev/sql", {
          method: "POST",
          body: { joinType: "INNER" },
        })
      ),
    ];

    for (const res of adminChecks) {
      assert.equal(res.status, 401);
    }

    const userRouteChecks = [
      await dashboardGET(makeNextRequest("/api/dashboard")),
      await pendingMedicinesGET(makeNextRequest("/api/medicines/pending")),
      await profileGET(makeNextRequest("/api/profile")),
      await logoutAllPOST(makeNextRequest("/api/auth/logout-all", { method: "POST" })),
    ];

    for (const res of userRouteChecks) {
      assert.equal(res.status, 401);
    }

    const mwAudit = await middleware(makeNextRequest("/api/audit-logs"));
    assert.equal(mwAudit.status, 401);
  });

  it("2. Normal users (USER role) receive HTTP 403 on all admin routes while retaining user access", async () => {
    const adminResponses = [
      await medicinesGET(makeNextRequest("/api/medicines", { token: userToken })),
      await approvePATCH(
        makeNextRequest("/api/medicines/med-pending-1/approve", {
          method: "PATCH",
          token: userToken,
        }),
        { params: Promise.resolve({ id: "med-pending-1" }) }
      ),
      await rejectPATCH(
        makeNextRequest("/api/medicines/med-pending-1/reject", {
          method: "PATCH",
          token: userToken,
          body: { reason: "Unauthorized attempt" },
        }),
        { params: Promise.resolve({ id: "med-pending-1" }) }
      ),
      await auditLogsGET(makeNextRequest("/api/audit-logs", { token: userToken })),
      await aiAuditPOST(
        makeNextRequest("/api/ai/audit", {
          method: "POST",
          token: userToken,
          body: { medicineName: "Paracetamol", formulation: "500mg Tablet" },
        })
      ),
      await devSqlPOST(
        makeNextRequest("/api/dev/sql", {
          method: "POST",
          token: userToken,
          body: { joinType: "INNER" },
        })
      ),
    ];

    for (const res of adminResponses) {
      assert.equal(res.status, 403);
      const data = (await res.json()) as { success: boolean; message: string };
      assert.equal(data.success, false);
      assert.equal(data.message, "Admin access required");
    }

    // Middleware also blocks non-admin on newly protected admin endpoints
    for (const path of ["/api/audit-logs", "/api/ai/audit", "/api/dev/sql", "/api/medicines"]) {
      const mwRes = await middleware(makeNextRequest(path, { token: userToken }));
      assert.equal(mwRes.status, 403);
    }

    // Non-privileged USER can still access user-level routes
    const dashRes = await dashboardGET(makeNextRequest("/api/dashboard", { token: userToken }));
    assert.equal(dashRes.status, 200);
    const profRes = await profileGET(makeNextRequest("/api/profile", { token: userToken }));
    assert.equal(profRes.status, 200);
  });

  it("3. Authorized administrators can log in with DB role JWT claims and access admin routes", async () => {
    // Login issues signed JWT containing DB role
    const loginRes = await loginPOST(
      makeNextRequest("/api/auth/login", {
        method: "POST",
        body: { email: adminUser.email, password: "Password123!" },
      })
    );
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get("set-cookie") || "";
    const match = /token=([^;]+)/.exec(setCookie);
    assert.ok(match, "Expected token cookie on login");
    const issuedJwt = match[1];
    const decoded = jwt.verify(issuedJwt, TEST_SECRET) as { id: string; role: string };
    assert.equal(decoded.id, adminUser.id);
    assert.equal(decoded.role, "ADMIN");

    // Middleware passes ADMIN token
    const mwRes = await middleware(makeNextRequest("/api/audit-logs", { token: issuedJwt }));
    assert.equal(mwRes.status, 200);

    // Admin routes succeed
    const listRes = await medicinesGET(makeNextRequest("/api/medicines", { token: issuedJwt }));
    assert.equal(listRes.status, 200);

    const approveRes = await approvePATCH(
      makeNextRequest("/api/medicines/med-pending-1/approve", {
        method: "PATCH",
        token: issuedJwt,
      }),
      { params: Promise.resolve({ id: "med-pending-1" }) }
    );
    assert.equal(approveRes.status, 200);

    const rejectRes = await rejectPATCH(
      makeNextRequest("/api/medicines/med-pending-2/reject", {
        method: "PATCH",
        token: issuedJwt,
        body: { reason: "Expired batch" },
      }),
      { params: Promise.resolve({ id: "med-pending-2" }) }
    );
    assert.equal(rejectRes.status, 200);

    const logsRes = await auditLogsGET(makeNextRequest("/api/audit-logs", { token: issuedJwt }));
    assert.equal(logsRes.status, 200);
    const logsBody = (await logsRes.json()) as { data: unknown[] };
    assert.equal(logsBody.data.length, 2);

    const aiRes = await aiAuditPOST(
      makeNextRequest("/api/ai/audit", {
        method: "POST",
        token: issuedJwt,
        body: { medicineName: "Paracetamol", formulation: "500mg Tablet", price: 12 },
      })
    );
    assert.equal(aiRes.status, 200);

    const sqlRes = await devSqlPOST(
      makeNextRequest("/api/dev/sql", {
        method: "POST",
        token: issuedJwt,
        body: { joinType: "INNER" },
      })
    );
    assert.equal(sqlRes.status, 200);
  });

  it("3b. Stale ADMIN JWT is rejected with HTTP 403 after user is demoted in the database", async () => {
    // Admin starts with a valid signed JWT claiming role: "ADMIN"
    assert.equal(
      (await auditLogsGET(makeNextRequest("/api/audit-logs", { token: adminToken }))).status,
      200
    );

    // Demote user in the database while old JWT is still unexpired
    adminUser.role = Role.USER;

    const staleRes = await auditLogsGET(
      makeNextRequest("/api/audit-logs", { token: adminToken })
    );
    assert.equal(staleRes.status, 403);
    const staleJson = (await staleRes.json()) as { message: string };
    assert.equal(staleJson.message, "Admin access required");
  });

  it("4. Users cannot promote themselves via email domain, signup body, or profile updates", async () => {
    // 4a. Signing up with @mediapprove.com must NOT grant ADMIN
    const domainSignupRes = await signupPOST(
      makeNextRequest("/api/auth/signup", {
        method: "POST",
        body: {
          fullName: "External Attacker",
          email: "attacker@mediapprove.com",
          phone: "+15551234567",
          password: "SecurePassword123!",
        },
      })
    );
    assert.equal(domainSignupRes.status, 200);
    const domainSignupJson = (await domainSignupRes.json()) as {
      admin: { email: string; role: string };
    };
    assert.equal(domainSignupJson.admin.role, "USER");
    const dbUser = store.users.find((u) => u.email === "attacker@mediapprove.com");
    assert.equal(dbUser?.role, Role.USER);

    // 4b. Passing role: "ADMIN" during signup is rejected with 403
    const roleSignupRes = await signupPOST(
      makeNextRequest("/api/auth/signup", {
        method: "POST",
        body: {
          fullName: "Self Promoter",
          email: "promoter@example.com",
          phone: "+15551234568",
          password: "SecurePassword123!",
          role: "ADMIN",
        },
      })
    );
    assert.equal(roleSignupRes.status, 403);
    assert.equal(
      store.users.find((u) => u.email === "promoter@example.com"),
      undefined
    );

    // 4c. Passing role: "ADMIN" in PUT /api/profile is rejected with 403
    const profilePromoRes = await profilePUT(
      makeNextRequest("/api/profile", {
        method: "PUT",
        token: userToken,
        body: { name: "Still User", role: "ADMIN" },
      })
    );
    assert.equal(profilePromoRes.status, 403);
    assert.equal(
      store.users.find((u) => u.id === standardUser.id)?.role,
      Role.USER
    );
  });

  it("5. Tampered, wrong-secret, alg=none, and expired JWT tokens are rejected with HTTP 401", async () => {
    // 5a. Tamper payload role from USER -> ADMIN keeping original signature
    const [hdr, , sig] = userToken.split(".");
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        id: standardUser.id,
        email: standardUser.email,
        role: "ADMIN",
        tokenVersion: 0,
        exp: Math.floor(Date.now() / 1000) + 3600,
      })
    ).toString("base64url");
    const tamperedToken = `${hdr}.${tamperedPayload}.${sig}`;

    assert.equal(
      (await middleware(makeNextRequest("/api/audit-logs", { token: tamperedToken }))).status,
      401
    );
    assert.equal(
      (await auditLogsGET(makeNextRequest("/api/audit-logs", { token: tamperedToken }))).status,
      401
    );

    // 5b. Token signed with wrong secret
    const forgedToken = jwt.sign(
      { id: adminUser.id, email: adminUser.email, role: "ADMIN", tokenVersion: 0 },
      "attacker-forged-secret",
      { algorithm: "HS256", expiresIn: "1h" }
    );
    assert.equal(
      (await middleware(makeNextRequest("/api/medicines", { token: forgedToken }))).status,
      401
    );
    assert.equal(
      (await medicinesGET(makeNextRequest("/api/medicines", { token: forgedToken }))).status,
      401
    );

    // 5c. alg=none unsigned JWT
    const noneHeader = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const nonePayload = Buffer.from(
      JSON.stringify({
        id: adminUser.id,
        email: adminUser.email,
        role: "ADMIN",
        exp: Math.floor(Date.now() / 1000) + 3600,
      })
    ).toString("base64url");
    const noneToken = `${noneHeader}.${nonePayload}.`;
    assert.equal(
      (await middleware(makeNextRequest("/api/audit-logs", { token: noneToken }))).status,
      401
    );
    assert.equal(
      (await auditLogsGET(makeNextRequest("/api/audit-logs", { token: noneToken }))).status,
      401
    );

    // 5d. Expired JWT
    const expiredToken = jwt.sign(
      { id: adminUser.id, email: adminUser.email, role: "ADMIN", tokenVersion: 0 },
      TEST_SECRET,
      { algorithm: "HS256", expiresIn: -10 }
    );
    assert.equal(
      (await middleware(makeNextRequest("/api/audit-logs", { token: expiredToken }))).status,
      401
    );
    assert.equal(
      (await auditLogsGET(makeNextRequest("/api/audit-logs", { token: expiredToken }))).status,
      401
    );
  });
});
