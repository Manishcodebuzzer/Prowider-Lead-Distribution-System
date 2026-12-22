import { siteConfig } from "@/config/site";

export function SiteFooter() {
  const year = new Date().getFullYear();

  return (
    <footer className="border-t bg-background">
      <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-2 px-4 py-6 text-xs text-muted-foreground sm:flex-row sm:px-6 lg:px-8">
        <p>{siteConfig.fullName}</p>
        <p>
          &copy; {year} {siteConfig.name}. Built with Next.js, TypeScript,
          PostgreSQL &amp; Prisma.
        </p>
      </div>
    </footer>
  );
}
