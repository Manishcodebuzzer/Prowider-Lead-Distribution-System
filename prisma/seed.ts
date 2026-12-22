import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "../src/generated/prisma/client";
import { getServerEnv } from "../src/lib/validations/env";

const DEFAULT_MONTHLY_QUOTA = 10;

const INITIAL_SERVICES = [
  {
    name: "Service 1",
    slug: "service-1",
    description:
      "Primary service line assigned to mandatory Provider 1 and two rotating providers among Providers 2, 3, and 4.",
  },
  {
    name: "Service 2",
    slug: "service-2",
    description:
      "Secondary service line assigned to mandatory Provider 5 and two rotating providers among Providers 6, 7, and 8.",
  },
  {
    name: "Service 3",
    slug: "service-3",
    description:
      "Shared service line assigned to mandatory Providers 1 and 4 and one rotating provider among Providers 2, 3, 5, 6, 7, and 8.",
  },
] as const;

const INITIAL_PROVIDERS = [
  {
    name: "Provider 1",
    email: "provider1@example.com",
    serviceSlugs: ["service-1", "service-3"],
  },
  {
    name: "Provider 2",
    email: "provider2@example.com",
    serviceSlugs: ["service-1", "service-3"],
  },
  {
    name: "Provider 3",
    email: "provider3@example.com",
    serviceSlugs: ["service-1", "service-3"],
  },
  {
    name: "Provider 4",
    email: "provider4@example.com",
    serviceSlugs: ["service-1", "service-3"],
  },
  {
    name: "Provider 5",
    email: "provider5@example.com",
    serviceSlugs: ["service-2", "service-3"],
  },
  {
    name: "Provider 6",
    email: "provider6@example.com",
    serviceSlugs: ["service-2", "service-3"],
  },
  {
    name: "Provider 7",
    email: "provider7@example.com",
    serviceSlugs: ["service-2", "service-3"],
  },
  {
    name: "Provider 8",
    email: "provider8@example.com",
    serviceSlugs: ["service-2", "service-3"],
  },
] as const;

/**
 * Returns the first day of the current calendar month normalized to UTC midnight.
 * Matches ProviderMonthlyQuota.month (@db.Date) with no timezone drift.
 */
function getCurrentMonthStartUtc(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

function createSeedPrismaClient(): PrismaClient {
  const env = getServerEnv();
  const adapter = new PrismaPg({ connectionString: env.DATABASE_URL });

  return new PrismaClient({
    adapter,
    log: env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
}

async function seed(): Promise<void> {
  const prisma = createSeedPrismaClient();
  const currentMonth = getCurrentMonthStartUtc();

  try {
    const summary = await prisma.$transaction(async (tx) => {
      // 1. Seed the 3 services idempotently without overwriting existing fields.
      const serviceIdBySlug = new Map<string, string>();
      for (const serviceData of INITIAL_SERVICES) {
        const service = await tx.service.upsert({
          where: { slug: serviceData.slug },
          update: {},
          create: {
            name: serviceData.name,
            slug: serviceData.slug,
            description: serviceData.description,
            isActive: true,
          },
          select: { id: true, slug: true },
        });
        serviceIdBySlug.set(service.slug, service.id);
      }

      // 2. Seed the 8 providers idempotently without overwriting existing fields.
      const providerIdByEmail = new Map<string, string>();
      for (const providerData of INITIAL_PROVIDERS) {
        const provider = await tx.provider.upsert({
          where: { email: providerData.email },
          update: {},
          create: {
            name: providerData.name,
            email: providerData.email,
            isActive: true,
            monthlyQuota: DEFAULT_MONTHLY_QUOTA,
          },
          select: { id: true, email: true },
        });
        if (provider.email) {
          providerIdByEmail.set(provider.email, provider.id);
        }
      }

      // 3. Seed the 16 provider-service mappings (unique on [providerId, serviceId]).
      const mappingRows = INITIAL_PROVIDERS.flatMap((providerData) => {
        const providerId = providerIdByEmail.get(providerData.email);
        if (!providerId) {
          throw new Error(`Missing provider ID for ${providerData.email}`);
        }

        return providerData.serviceSlugs.map((slug) => {
          const serviceId = serviceIdBySlug.get(slug);
          if (!serviceId) {
            throw new Error(`Missing service ID for ${slug}`);
          }

          return { providerId, serviceId };
        });
      });

      const mappingResult = await tx.providerService.createMany({
        data: mappingRows,
        skipDuplicates: true,
      });

      // 4. Seed 1 allocation state per service; never reset existing rotationIndex.
      const allocationStateRows = Array.from(serviceIdBySlug.values()).map(
        (serviceId) => ({
          serviceId,
          rotationIndex: 0,
        }),
      );

      const allocationStateResult = await tx.allocationState.createMany({
        data: allocationStateRows,
        skipDuplicates: true,
      });

      // 5. Seed current UTC month quota per provider; never reset usedCount or quotaLimit.
      const quotaRows = Array.from(providerIdByEmail.values()).map(
        (providerId) => ({
          providerId,
          month: currentMonth,
          quotaLimit: DEFAULT_MONTHLY_QUOTA,
          usedCount: 0,
        }),
      );

      const quotaResult = await tx.providerMonthlyQuota.createMany({
        data: quotaRows,
        skipDuplicates: true,
      });

      return {
        month: currentMonth.toISOString().slice(0, 10),
        servicesTotal: serviceIdBySlug.size,
        providersTotal: providerIdByEmail.size,
        providerServicesCreated: mappingResult.count,
        allocationStatesCreated: allocationStateResult.count,
        monthlyQuotasCreated: quotaResult.count,
      };
    },
    {
      maxWait: 20_000,
      timeout: 30_000,
    });

    console.log("Seed completed successfully:", summary);
  } finally {
    await prisma.$disconnect();
  }
}

seed().catch((error: unknown) => {
  console.error(
    "Seed failed:",
    error instanceof Error ? error.message : "Unknown error",
  );
  process.exitCode = 1;
});
