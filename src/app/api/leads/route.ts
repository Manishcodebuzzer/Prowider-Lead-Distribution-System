import { NextResponse } from "next/server";

import { handleApiError, ValidationError } from "@/lib/errors";
import {
  createLeadSchema,
  leadListQuerySchema,
} from "@/lib/validations/lead";
import { createAndAllocateLead, listLeads } from "@/services/lead.service";

export async function POST(request: Request) {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ValidationError("Request body must be valid JSON.");
    }

    const input = createLeadSchema.parse(body);
    const result = await createAndAllocateLead(input);

    return NextResponse.json({ data: result }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const rawQuery: Record<string, string> = {};
    searchParams.forEach((value, key) => {
      rawQuery[key] = value;
    });

    const query = leadListQuerySchema.parse(rawQuery);
    const result = await listLeads(query);

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
