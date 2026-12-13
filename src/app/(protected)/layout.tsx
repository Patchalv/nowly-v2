import type { ReactNode } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { createClient } from '@/lib/supabase/server';
import { handleSupabaseError } from '@/lib/errors/supabase-error-handler';
import {
  ENSURE_ACCOUNT_RETRY_DELAY_MS,
  callEnsureAccount,
  sleep,
} from '@/lib/auth/ensure-account';
import { AppSidebar } from '@/components/app-sidebar';
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from '@/components/ui/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import { SentryUserContext } from '@/components/sentry-user-context';
import { OnboardingTour } from '@/components/features/onboarding/OnboardingTour';

// Reads the session cookie, so it can't be prerendered at build time.
export const dynamic = 'force-dynamic';

const SIDEBAR_COOKIE_NAME = 'sidebar_state';

interface ProtectedLayoutProps {
  children: ReactNode;
}

export default async function ProtectedLayout({
  children,
}: ProtectedLayoutProps) {
  // PRIMARY AUTH CHECK - reads the Neon Auth session
  const { user, error } = await getCurrentUser();

  if (error || !user) {
    redirect('/login');
  }

  // Create the profile, default workspace, categories, onboarding row and
  // sample tasks on the first visit. Does nothing for an existing account.
  const db = await createClient();
  // Retries once if a cold Neon compute hasn't set auth.uid() yet.
  const { error: ensureError, retried } = await callEnsureAccount(
    () => db.rpc('ensure_account'),
    sleep,
    ENSURE_ACCOUNT_RETRY_DELAY_MS
  );
  if (ensureError) {
    handleSupabaseError(ensureError, {
      operation: 'rpc',
      userId: user.id,
      source: 'ProtectedLayout.ensure_account',
      metadata: { retried },
    });
  }

  const cookieStore = await cookies();
  const sidebarCookie = cookieStore.get(SIDEBAR_COOKIE_NAME);

  // Default to open (true) if no cookie, otherwise parse the cookie value
  const defaultOpen =
    sidebarCookie?.value === undefined ? true : sidebarCookie.value === 'true';

  return (
    <TooltipProvider>
      <SidebarProvider defaultOpen={defaultOpen}>
        <AppSidebar />
        <SidebarInset>
          <header className="flex h-16 shrink-0 items-center gap-2 border-b px-4">
            <SidebarTrigger />
          </header>
          <main className="flex flex-1 flex-col p-4">{children}</main>
        </SidebarInset>
        <OnboardingTour />
      </SidebarProvider>
      {/* Set Sentry user context for error tracking in production */}
      <SentryUserContext />
    </TooltipProvider>
  );
}
