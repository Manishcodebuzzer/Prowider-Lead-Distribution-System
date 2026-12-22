import Link from "next/link";
import {
  ArrowRight,
  Database,
  GitBranch,
  LayoutDashboard,
  ShieldCheck,
  Workflow,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

const capabilities = [
  {
    title: "Structured Lead Capture",
    description:
      "Incoming customer enquiries are normalized and strictly validated with Zod schemas before reaching the business layer.",
    icon: ShieldCheck,
  },
  {
    title: "Automated Distribution",
    description:
      "Transactional routing combines mandatory providers with fair, persistent round-robin selection and atomic quota tracking.",
    icon: Workflow,
  },
  {
    title: "PostgreSQL & Prisma ORM",
    description:
      "Row-level locking, unique constraints, and check constraints preserve data integrity under concurrent requests.",
    icon: Database,
  },
  {
    title: "Live Provider Overview",
    description:
      "Track all providers, monthly quota limits, subscription statuses, and lead assignments with automatic visibility-aware updates.",
    icon: GitBranch,
  },
] as const;

const architectureLayers = [
  {
    path: "src/app/",
    detail: "Next.js App Router pages, customer enquiry form, dashboard, and API routes",
  },
  {
    path: "src/components/",
    detail: "Reusable UI primitives, enquiry form, polling hook, and dashboard views",
  },
  {
    path: "src/services/",
    detail: "Transactional allocation, lead recovery, provider, and webhook business logic",
  },
  {
    path: "src/lib/db/",
    detail: "Database client configuration and server-only PostgreSQL access",
  },
  {
    path: "src/lib/validations/",
    detail: "Zod schemas for leads, providers, subscriptions, webhooks, and env config",
  },
  {
    path: "src/types/",
    detail: "Shared TypeScript interfaces and API response contracts",
  },
] as const;

export default function HomePage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-24 lg:px-8">
      <section
        id="overview"
        className="flex flex-col items-start gap-6 border-b pb-16"
      >
        <Badge variant="secondary">Lead Generation &amp; Automatic Distribution</Badge>

        <div className="max-w-3xl space-y-4">
          <h1 className="text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">
            Prowider &ndash; Lead Generation &amp; Automatic Distribution System
          </h1>
          <p className="text-lg leading-relaxed text-muted-foreground">
            Submit customer service enquiries and monitor automated lead
            allocation across providers, service roles, monthly quotas, and
            subscriptions in real time.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <Button asChild size="lg">
            <Link href="/request-service">
              Request a Service
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </Button>
          <Button asChild variant="outline" size="lg">
            <Link href="/dashboard">
              <LayoutDashboard className="size-4" aria-hidden="true" />
              Open Provider Dashboard
            </Link>
          </Button>
        </div>
      </section>

      <section className="py-16">
        <div className="mb-8 space-y-2">
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">
            Core Platform Capabilities
          </h2>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Designed for reliable lead routing, transparent quota enforcement,
            and safe recovery.
          </p>
        </div>

        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {capabilities.map(({ title, description, icon: Icon }) => (
            <Card key={title}>
              <CardHeader>
                <span className="mb-2 flex size-9 items-center justify-center rounded-lg bg-secondary text-foreground">
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                <CardTitle>{title}</CardTitle>
              </CardHeader>
              <CardContent>
                <CardDescription>{description}</CardDescription>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      <section id="architecture" className="border-t pt-16">
        <div className="mb-8 space-y-2">
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">
            Repository Structure
          </h2>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Database operations and business logic remain strictly separated
            from presentation components.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {architectureLayers.map((layer) => (
            <Card key={layer.path} className="gap-2 p-5">
              <code className="text-sm font-semibold text-foreground">
                {layer.path}
              </code>
              <p className="text-sm text-muted-foreground">{layer.detail}</p>
            </Card>
          ))}
        </div>
      </section>
    </div>
  );
}
