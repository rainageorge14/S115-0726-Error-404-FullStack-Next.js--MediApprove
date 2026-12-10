import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { sendEmail, getPasswordResetTemplate } from "@/lib/email";
import { z } from "zod";
import crypto from "crypto";

const forgotPasswordSchema = z.object({
  email: z.string().email("Invalid email address"),
});

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const parsed = forgotPasswordSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: parsed.error.issues[0].message },
        { status: 400 }
      );
    }

    const { email } = parsed.data;

    // =========================================================================
    // DESIGN DECISION: SEQUENTIAL AWAITs vs PROMISE.ALL
    // =========================================================================
    // why sequential awaits instead of Promise.all for user lookup & update?
    // 
    // 1. DATA DEPENDENCY:
    //    We cannot update a user's reset token until we verify the user actually
    //    exists in our system and retrieve their unique database identifier ('user.id').
    //    Promise.all executes promises concurrently, meaning we would be forced to
    //    trigger the lookup and the update at the same time, which is impossible since
    //    the update query requires 'user.id' and verification of existence.
    //
    // 2. PERFORMANCE IMPLICATIONS:
    //    - Sequential awaits: Latency is additive (T_total ≈ T_lookup + T_update + T_email).
    //      While this takes longer than concurrent execution, it is the only correct approach
    //      when there is a strict data dependency.
    //    - Promise.all: Latency is determined by the slowest promise (T_total ≈ max(T_1, T_2)).
    //      We only use Promise.all when operations are completely independent (e.g., loading
    //      static configuration and looking up a user concurrently).
    //
    // 3. ERROR HANDLING & STATE INTEGRITY:
    //    - Sequential awaits: If prisma.user.findUnique fails (e.g., database connection down),
    //      the execution halts immediately. The second write operation (prisma.user.update) and
    //      the third (sendEmail) are never triggered. This prevents cascading errors, avoids
    //      running unnecessary code, and preserves state integrity.
    //    - Promise.all: If one promise rejects, Promise.all immediately rejects the entire batch
    //      (fail-fast). However, other pending operations in the array continue executing in
    //      the background, which can cause side effects (e.g., updating a DB record even though
    //      another critical check failed).
    // =========================================================================

    // Phase 1: User Lookup & Validation
    let user;
    try {
      user = await prisma.user.findUnique({
        where: { email: email.toLowerCase() },
      });
    } catch (dbError) {
      console.error("Database error during user lookup:", dbError);
      return NextResponse.json(
        { success: false, message: "Database connection failed." },
        { status: 500 }
      );
    }

    // Generic response to mitigate email enumeration / user discovery attacks
    const genericResponse = {
      success: true,
      message: "If an account with this email exists, a password reset link has been sent.",
    };

    if (!user) {
      return NextResponse.json(genericResponse);
    }

    // Phase 2: Token Generation & Secure Hashing
    // Generating crypto-secure random bytes is synchronous and CPU-bound, not I/O-bound.
    const rawToken = crypto.randomBytes(32).toString("hex");
    const hashedToken = crypto
      .createHash("sha256")
      .update(rawToken)
      .digest("hex");

    // Token expires in 15 minutes
    const tokenExpires = new Date(Date.now() + 15 * 60 * 1000);

    // Phase 3: Persisting the Reset Token in the Database
    try {
      await prisma.user.update({
        where: { id: user.id },
        data: {
          resetPasswordToken: hashedToken,
          resetPasswordExpires: tokenExpires,
        },
      });
    } catch (dbUpdateError) {
      console.error("Failed to update password reset token in DB:", dbUpdateError);
      return NextResponse.json(
        { success: false, message: "Failed to process request. Please try again." },
        { status: 500 }
      );
    }

    // Phase 4: Delivery (Email Sending)
    // Build reset link (dynamic base URL based on headers)
    const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "localhost:3000";
    const protocol = req.headers.get("x-forwarded-proto") || "http";
    const origin = `${protocol}://${host}`;
    const resetLink = `${origin}/reset-password?token=${rawToken}`;

    const htmlContent = getPasswordResetTemplate(user.name, resetLink);

    try {
      await sendEmail({
        to: user.email,
        subject: "Password Reset Request - MediApprove",
        html: htmlContent,
      });
    } catch (emailError) {
      console.error("Error sending password reset email:", emailError);
      // We still return genericResponse to the client to avoid confusing them, 
      // but we log the critical server-side error so operations can investigate.
      // Alternatively, we could fail the request, but since DB state has changed, 
      // logging is the most practical action.
    }

    return NextResponse.json(genericResponse);
  } catch (error) {
    console.error("Forgot password API unexpected error:", error);
    return NextResponse.json(
      { success: false, message: "An unexpected error occurred. Please try again later." },
      { status: 500 }
    );
  }
}
