import { getPrismaClient } from "@/lib/db/prisma";
import type { ServiceSummaryDto } from "@/types/lead";

export async function listActiveServices(): Promise<ServiceSummaryDto[]> {
  const prisma = getPrismaClient();

  return prisma.service.findMany({
    where: { isActive: true },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
    },
  });
}
