import { NextResponse } from "next/server";
import { Role } from "@prisma/client";
import prisma from "@/lib/prisma";
import { hashPassword } from "@/lib/hash";
import { z } from "zod";

const signupSchema = z.object({
  fullName: z.string().trim().min(1, "Full name is required"),
  email: z.string().trim().email("Invalid email address"),
  phone: z.string().trim().regex(/^\+?[0-9\s\-()]{7,20}$/, "Invalid phone number format"),
  password: z.string().min(8, "Password must be at least 8 characters"),
});

export async function POST(req: Request) {
  try {
    const body = await req.json();

    // Prevent clients from assigning themselves roles during public registration
    if (
      typeof body === "object" &&
      body !== null &&
      "role" in body &&
      body.role !== undefined
    ) {
      return NextResponse.json(
        {
          success: false,
          message: "Self-assigning user roles during registration is not permitted.",
        },
        { status: 403 }
      );
    }

    const parsed = signupSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: parsed.error.issues[0].message },
        { status: 400 }
      );
    }

    const { fullName, email, phone, password } = parsed.data;
    const normalizedEmail = email.trim().toLowerCase();

    // Check if email already exists (case-insensitive)
    const existingUser = await prisma.user.findFirst({
      where: {
        email: {
          equals: normalizedEmail,
          mode: "insensitive",
        },
      },
    });

    if (existingUser) {
      return NextResponse.json(
        { success: false, message: "An account with this email address already exists." },
        { status: 409 }
      );
    }

    // Hash password
    const hashedPassword = await hashPassword(password);

    // Public registration always creates a non-privileged USER regardless of email domain
    const user = await prisma.user.create({
      data: {
        name: fullName.trim(),
        email: normalizedEmail,
        phone: phone.trim(),
        password: hashedPassword,
        role: Role.USER,
      },
    });

    return NextResponse.json({
      success: true,
      message: "Account created successfully.",
      admin: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    });
  } catch (error) {
    console.error("Signup error:", error);
    return NextResponse.json(
      { success: false, message: "Internal Server Error" },
      { status: 500 }
    );
  }
}
