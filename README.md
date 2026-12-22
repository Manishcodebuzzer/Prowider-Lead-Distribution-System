# Prowider – Lead Generation & Automatic Distribution System

A full-stack application for capturing, validating, and automatically distributing leads. Built incrementally with clean, modular architecture and strict separation between presentation, API handlers, business logic, validation, and database access.

## Tech Stack

- **Framework:** Next.js (App Router)
- **UI Library:** React 19
- **Language:** TypeScript (strict mode)
- **Styling:** Tailwind CSS v4 & shadcn/ui conventions
- **Validation:** Zod
- **Database:** PostgreSQL
- **ORM:** Prisma ORM 7 (with `@prisma/adapter-pg`)
- **Linting:** ESLint (flat config with `eslint-config-next`)

## Project Structure

```text
.
├── prisma/
│   └── schema.prisma         # PostgreSQL datasource & generator (no models yet)
├── prisma7.config.ts         # Prisma 7 CLI configuration
├── src/
│   ├── app/                  # Next.js App Router pages, layouts, and API routes
│   │   ├── api/
│   │   │   └── health/       # Application liveness endpoint
│   │   ├── error.tsx         # Route-level error boundary
│   │   ├── globals.css       # Tailwind CSS v4 & theme CSS variables
│   │   ├── layout.tsx        # Root layout with metadata, header, and footer
│   │   ├── not-found.tsx     # 404 fallback page
│   │   └── page.tsx          # Minimal homepage introducing Prowider
│   ├── components/
│   │   ├── layout/           # Shared layout components (header, footer)
│   │   └── ui/               # Reusable shadcn/ui primitives
│   ├── config/
│   │   └── site.ts           # Centralized site metadata
│   ├── lib/
│   │   ├── db/               # Database client setup (server-only)
│   │   ├── validations/      # Zod validation schemas (starting with env)
│   │   └── utils.ts          # Shared utilities (`cn` class-name helper)
│   ├── services/             # Domain business logic (future phases)
│   └── types/                # Shared TypeScript interfaces
├── .env.example              # Environment variable placeholders
├── components.json           # shadcn/ui configuration
├── eslint.config.mjs         # ESLint flat configuration
├── next.config.ts            # Next.js configuration
├── postcss.config.mjs        # PostCSS configuration for Tailwind CSS v4
└── tsconfig.json             # TypeScript configuration
```

## Getting Started

### 1. Prerequisites

- Node.js `>= 20.19.0` (LTS recommended)
- npm `>= 10`
- PostgreSQL database (local or hosted)

### 2. Install Dependencies

```bash
npm install
```

### 3. Configure Environment Variables

Copy the example environment file and update the values with your PostgreSQL credentials:

```bash
cp .env.example .env
```

Required variables in `.env`:

| Variable | Description | Example |
| --- | --- | --- |
| `DATABASE_URL` | PostgreSQL connection string used by Prisma | `postgresql://USERNAME:PASSWORD@localhost:5432/prowider?schema=public` |
| `NODE_ENV` | Runtime environment (`development`, `test`, `production`) | `development` |
| `NEXT_PUBLIC_APP_URL` | Public base URL of the app | `http://localhost:3000` |

> Never commit `.env` or hardcode real credentials in source files.

### 4. Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the Next.js development server at `http://localhost:3000` |
| `npm run build` | Build the production bundle |
| `npm run start` | Start the production server |
| `npm run lint` | Run ESLint across the repository |
| `npm run typecheck` | Run TypeScript type checking (`tsc --noEmit`) |
| `npm run db:validate` | Validate `prisma/schema.prisma` |
| `npm run db:generate` | Generate the Prisma client |

## Phase Status

- **Phase 1 (Current):** Project initialization, TypeScript, Tailwind CSS, ESLint, shadcn/ui base setup, Prisma + PostgreSQL initialization, clean folder structure, environment placeholders, root layout, minimal homepage, and README.
- **Upcoming Phases:** Database schema design, lead capture & validation APIs, automatic lead distribution engine, payment workflows, and dashboards.
