import { useEffect, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { AppShell } from "@/components/app-shell";
import { cn } from "@/lib/utils";

/** Wraps a page in the app shell and redirects to /login if unauthenticated. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (!loading && !user) {
      navigate({ to: "/login" });
    }
  }, [loading, user, navigate]);

  return (
    <AppShell>
      {!user ? (
        <div className="grid min-h-[40vh] place-items-center text-tertiary">Redirecting…</div>
      ) : (
        children
      )}
    </AppShell>
  );
}

export function PageHeader({
  title,
  subtitle,
  right,
  titleClassName,
}: {
  title: string;
  subtitle?: string;
  right?: ReactNode;
  /** Extra classes for the <h1>, e.g. a page's own heading treatment. */
  titleClassName?: string;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className={cn("text-2xl font-semibold tracking-tight sm:text-3xl", titleClassName)}>
          {title}
        </h1>
        {subtitle ? <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p> : null}
      </div>
      {right}
    </div>
  );
}
