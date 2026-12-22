import { NextResponse } from "next/server";
import { ZodError } from "zod";

import { Prisma } from "@/generated/prisma/client";

export type AllocationFailureCode =
  | "SERVICE_INACTIVE"
  | "RULE_NOT_CONFIGURED"
  | "ALLOCATION_STATE_MISSING"
  | "MANDATORY_PROVIDER_UNAVAILABLE"
  | "MANDATORY_PROVIDER_QUOTA_EXHAUSTED"
  | "INSUFFICIENT_ROTATING_PROVIDERS";

/**
 * Represents an expected business-rule failure during allocation.
 * Distinct from infrastructure/database errors so the caller only marks the
 * lead as FAILED for deterministic business failures.
 */
export class AllocationRuleError extends Error {
  readonly code: AllocationFailureCode;

  constructor(code: AllocationFailureCode, message: string) {
    super(message);
    this.name = "AllocationRuleError";
    this.code = code;
  }
}

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(400, "VALIDATION_ERROR", message, details);
    this.name = "ValidationError";
  }
}

export class NotFoundError extends AppError {
  constructor(message: string, code = "NOT_FOUND") {
    super(404, code, message);
    this.name = "NotFoundError";
  }
}

export class ConflictError extends AppError {
  constructor(
    message: string,
    code = "CONFLICT",
    details?: Record<string, unknown>,
  ) {
    super(409, code, message, details);
    this.name = "ConflictError";
  }
}

export interface ApiErrorBody {
  error: string;
  code: string;
  details?: Record<string, unknown> | readonly { path: string; message: string }[];
}

export function isPrismaKnownError(
  error: unknown,
  code?: string,
): error is Prisma.PrismaClientKnownRequestError {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    return false;
  }
  return code === undefined ? true : error.code === code;
}

/**
 * Maps known application, validation, and Prisma errors to safe HTTP responses.
 * Never exposes connection strings, SQL statements, or stack traces to clients.
 */
export function handleApiError(error: unknown): NextResponse<ApiErrorBody> {
  if (error instanceof AppError) {
    return NextResponse.json(
      {
        error: error.message,
        code: error.code,
        ...(error.details ? { details: error.details } : {}),
      },
      { status: error.statusCode },
    );
  }

  if (error instanceof ZodError) {
    return NextResponse.json(
      {
        error: "Request validation failed",
        code: "VALIDATION_ERROR",
        details: error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      { status: 400 },
    );
  }

  if (isPrismaKnownError(error)) {
    switch (error.code) {
      case "P2002":
        return NextResponse.json(
          { error: "A record with this unique value already exists", code: "CONFLICT" },
          { status: 409 },
        );
      case "P2025":
        return NextResponse.json(
          { error: "Requested record was not found", code: "NOT_FOUND" },
          { status: 404 },
        );
      case "P2028":
        return NextResponse.json(
          {
            error: "Service is temporarily busy. Please try again later.",
            code: "TRANSACTION_TIMEOUT",
          },
          { status: 503 },
        );
      case "P2034":
        return NextResponse.json(
          {
            error: "A concurrent update conflicted. Please try again.",
            code: "TRANSACTION_CONFLICT",
          },
          { status: 503 },
        );
      default:
        break;
    }
  }

  console.error("Unhandled API error:", error instanceof Error ? error.name : "UnknownError");

  return NextResponse.json(
    { error: "Internal server error", code: "INTERNAL_ERROR" },
    { status: 500 },
  );
}
