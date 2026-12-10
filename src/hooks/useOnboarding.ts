'use client';

import { useCallback, useMemo, useEffect } from 'react';
import {
  useQuery,
  useUpdateMutation,
} from '@supabase-cache-helpers/postgrest-react-query';
// Note: useQueryClient removed - using refetch from useQuery instead
import * as Sentry from '@sentry/nextjs';
import { createClient } from '@/lib/supabase/client';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { handleSupabaseError } from '@/lib/errors/supabase-error-handler';
import type { OnboardingState } from '@/types/onboarding';
import { TooltipType } from '@/types/onboarding';

/**
 * Hook for managing user onboarding state.
 *
 * Provides:
 * - Current onboarding state from database
 * - `shouldShowTour` - whether to show the initial tour
 * - `completeTour` - mutation to mark tour as complete
 * - `dismissTooltip` - function to dismiss a contextual tooltip
 * - `hasSeenTooltip` - check if a tooltip has been dismissed
 *
 * @example
 * ```tsx
 * const { shouldShowTour, completeTour, hasSeenTooltip, dismissTooltip } = useOnboarding();
 *
 * if (shouldShowTour) {
 *   // Show onboarding tour
 * }
 *
 * // After tour completes:
 * completeTour.mutate();
 *
 * // For contextual tooltips:
 * if (!hasSeenTooltip(TooltipType.TASK_DIALOG_SCHEDULED_DUE)) {
 *   // Show tooltip
 *   await dismissTooltip(TooltipType.TASK_DIALOG_SCHEDULED_DUE);
 * }
 * ```
 */
export function useOnboarding() {
  const supabase = createClient();
  const { data: currentUser } = useCurrentUser();

  // Fetch onboarding state (RLS ensures we only get our own record)
  // Use maybeSingle() instead of single() to return null for new users
  // who don't have an onboarding record yet (records are created lazily)
  const {
    data,
    isLoading,
    error: fetchError,
    refetch,
  } = useQuery(supabase.from('user_onboarding').select('*').maybeSingle());

  // Log fetch errors in useEffect to avoid re-logging on every render
  useEffect(() => {
    if (fetchError) {
      handleSupabaseError(fetchError, {
        table: 'user_onboarding',
        operation: 'select',
        source: 'useOnboarding',
      });
    }
  }, [fetchError]);

  // Mutation to update onboarding record
  const updateMutation = useUpdateMutation(
    supabase.from('user_onboarding'),
    ['id'],
    null,
    {
      onError: (error) => {
        handleSupabaseError(error, {
          table: 'user_onboarding',
          operation: 'update',
          source: 'useOnboarding.updateMutation',
        });
      },
    }
  );

  // Read the fields the callbacks below depend on once, so each memo's
  // dependency list matches what it reads (the React Compiler rejects
  // `data?.x` dependencies when the body reads through `data`).
  const onboardingId = data?.id;
  const dismissedTooltips = data?.dismissed_tooltips;

  // Computed: should we show the tour?
  // Returns true for new users (no record) or users who haven't completed the tour
  const shouldShowTour = useMemo(() => {
    if (isLoading) return false;
    // No record means new user who hasn't seen the tour
    if (!data) return true;
    return !data.initial_tour_completed;
  }, [data, isLoading]);

  /**
   * Mark the initial tour as complete.
   * Call this when the user finishes or skips the tour.
   * Uses upsert to handle both new users (insert) and existing users (update).
   */
  const completeTour = useMemo(() => {
    const doCompleteTour = async () => {
      Sentry.addBreadcrumb({
        category: 'onboarding',
        message: 'Marking tour as complete',
        level: 'info',
      });

      // If we have an existing record, update it
      if (onboardingId) {
        await updateMutation.mutateAsync({
          id: onboardingId,
          initial_tour_completed: true,
          initial_tour_completed_at: new Date().toISOString(),
        });
        return;
      }

      // No existing record - create one via upsert
      if (!currentUser) {
        Sentry.captureException(new Error('No user found'), {
          tags: {
            feature: 'onboarding',
            operation: 'completeTour',
          },
        });
        return;
      }

      // Upsert the onboarding record (insert or update on conflict)
      const { error } = await supabase.from('user_onboarding').upsert(
        {
          user_id: currentUser.id,
          initial_tour_completed: true,
          initial_tour_completed_at: new Date().toISOString(),
          dismissed_tooltips: [],
        },
        { onConflict: 'user_id' }
      );

      if (error) {
        handleSupabaseError(error, {
          table: 'user_onboarding',
          operation: 'upsert',
          source: 'useOnboarding.completeTour',
        });
        throw error;
      }

      // Refetch to get the new record
      await refetch();
    };

    return {
      ...updateMutation,
      mutate: () => {
        doCompleteTour().catch(() => {
          // Error already logged in doCompleteTour
        });
      },
      mutateAsync: doCompleteTour,
    };
  }, [onboardingId, updateMutation, supabase, refetch, currentUser]);

  /**
   * Check if a tooltip has been dismissed by the user.
   */
  const hasSeenTooltip = useCallback(
    (tooltipType: TooltipType): boolean => {
      if (!dismissedTooltips) return false;
      return dismissedTooltips.includes(tooltipType);
    },
    [dismissedTooltips]
  );

  /**
   * Dismiss a contextual tooltip (add to dismissed_tooltips array).
   * The tooltip won't be shown again after being dismissed.
   */
  const dismissTooltip = useCallback(
    async (tooltipType: TooltipType): Promise<void> => {
      if (!onboardingId) return;

      // Don't dismiss if already dismissed
      if (hasSeenTooltip(tooltipType)) return;

      Sentry.addBreadcrumb({
        category: 'onboarding',
        message: `Dismissing tooltip: ${tooltipType}`,
        level: 'info',
      });

      const updatedTooltips = [...(dismissedTooltips || []), tooltipType];

      try {
        const { error } = await supabase
          .from('user_onboarding')
          .update({ dismissed_tooltips: updatedTooltips })
          .eq('id', onboardingId);

        if (error) {
          handleSupabaseError(error, {
            table: 'user_onboarding',
            operation: 'update',
            source: 'useOnboarding.dismissTooltip',
            metadata: { tooltipType },
          });
          throw error;
        }

        // Refetch to get updated data
        await refetch();
      } catch (err) {
        // Error already logged, just re-throw
        throw err;
      }
    },
    [onboardingId, dismissedTooltips, hasSeenTooltip, supabase, refetch]
  );

  return {
    /** Current onboarding state from database */
    data: data as OnboardingState | null,
    /** Loading state for initial fetch */
    isLoading,
    /** Whether to show the initial onboarding tour */
    shouldShowTour,
    /** Mutation to mark tour as complete */
    completeTour,
    /** Check if a tooltip has been dismissed */
    hasSeenTooltip,
    /** Dismiss a contextual tooltip */
    dismissTooltip,
  };
}

// Re-export TooltipType for convenience
export { TooltipType };
