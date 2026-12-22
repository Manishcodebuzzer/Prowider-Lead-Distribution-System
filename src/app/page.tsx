import Link from "next/link";
import {
  ArrowRight,
  Database,
  GitBranch,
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
      "Incoming lead submissions will be strictly validated with Zod schemas before reaching the business layer.",
    icon: ShieldCheck,
  },
  {
    title: "Automated Distribution",
    description:
      "Dedicated service modules isolate routing rules so leads are assigned consistently and transparently.",
    icon: Workflow,
  },
  {
    title: "PostgreSQL & Prisma ORM",
    description:
      "Relational persistence is configured with PostgreSQL and Prisma to ensure integrity across future workflows.",
    icon: Database,
  },
  {
    title: "Modular Architecture",
    description:
      "Clear boundaries separate UI components, API routes, validation schemas, database access, and shared types.",
    icon: GitBranch,
  },
] as const;

const architectureLayers = [
  { path: "src/app/", detail: "Next.js App Router pages, layouts, and API route handlers" },
  { path: "src/components/", detail: "Reusable UI primitives and shared layout components" },
  { path: "src/services/", detail: "Domain business logic kept outside React components" },
  { path: "src/lib/db/", detail: "Database client configuration and server-only access" },
  { path: "src/lib/validations/", detail: "Zod schemas for input and environment validation" },
  { path: "src/types/", detail: "Shared TypeScript interfaces and contract definitions" },
] as const;

export default function HomePage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-24 lg:px-8">
      <section
        id="overview"
        className="flex flex-col items-start gap-6 border-b pb-16"
      >
        <Badge variant="secondary">Phase 1 &middot; Project Foundation</Badge>

        <div className="max-w-3xl space-y-4">
          <h1 className="text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">
            Prowider &ndash; Lead Generation &amp; Automatic Distribution System
          </h1>
          <p className="text-lg leading-relaxed text-muted-foreground">
            A full-stack platform designed to capture qualified leads and route
            them automatically with reliable, maintainable architecture. This
            initial foundation configures the Next.js App Router, TypeScript,
            Tailwind CSS, shadcn/ui conventions, Zod, and Prisma with PostgreSQL.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <Button asChild size="lg">
            <Link href="#architecture">
              View Architecture
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </Button>
          <Button asChild variant="outline" size="lg">
            <Link href="/api/health">Health Endpoint</Link>
          </Button>
        </div>
      </section>

      <section className="py-16">
        <div className="mb-8 space-y-2">
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">
            Core Design Pillars
          </h2>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Prepared for incremental development across schema design, lead
            distribution logic, and operational workflows.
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
