import Link from "next/link";
import { Layers } from "lucide-react";

import { siteConfig } from "@/config/site";

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 w-full border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <Link
          href="/"
          className="flex shrink-0 items-center gap-2.5 text-sm font-semibold tracking-tight text-foreground"
        >
          <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Layers className="size-4" aria-hidden="true" />
          </span>
          <span>{siteConfig.name}</span>
        </Link>

        <nav aria-label="Primary" className="flex items-center gap-4 text-sm sm:gap-6">
          <Link
            href="/"
            className="text-muted-foreground transition-colors hover:text-foreground"
          >
            Home
          </Link>
          <Link
            href="/request-service"
            className="text-muted-foreground transition-colors hover:text-foreground"
          >
            Request Service
          </Link>
          <Link
            href="/dashboard"
            className="text-muted-foreground transition-colors hover:text-foreground"
          >
            Dashboard
          </Link>
          <Link
            href="/test-tools"
            className="text-muted-foreground transition-colors hover:text-foreground"
          >
            Test Tools
          </Link>
        </nav>
      </div>
    </header>
  );
}
