import { useEffect } from 'react';

import { useLocation } from 'react-router-dom';

import { useAuth } from '../../../../admin/src/features/Auth';
import { useNotification } from '../../../../admin/src/features/Notifications';
import { useGetAiUsageQuery } from '../services/ai';

import { useAIAvailability } from './useAIAvailability';

const STORAGE_KEY = 'STRAPI_AI_CREDITS_WARNINGS';

/**
 * Returns the warning levels already shown to the user during the given billing period.
 */
const readWarningLevels = (key: string, period: string) => {
  try {
    const stored = JSON.parse(window.localStorage.getItem(key) ?? 'null');

    return new Set<number>(stored?.period === period ? stored.levels : []);
  } catch {
    return new Set<number>();
  }
};

/**
 * Triggers a warning notification if AI usage is above a threshold (default 80%).
 * @param threshold - Usage percentage (0-1) at which to warn. Default: 0.8 (80%)
 */
export function useAIUsageWarning(threshold: number = 0.8) {
  const location = useLocation();
  const isAuthPage = location.pathname.startsWith('/auth');
  const { toggleNotification } = useNotification();
  const isAIEnabled = useAIAvailability();
  const userId = useAuth('useAIUsageWarning', (state) => state.user?.id);
  const { data, isLoading, error } = useGetAiUsageQuery(undefined, {
    refetchOnMountOrArgChange: true,
    skip: !isAIEnabled || isAuthPage,
  });

  useEffect(() => {
    if (isAuthPage || isLoading || error || !data?.subscription?.cmsAiEnabled || !isAIEnabled)
      return;

    if (userId === undefined) return;

    const totalCredits = data.subscription.cmsAiCreditsBase;
    const usedCredits = data.cmsAiCreditsUsed;
    const maxCredits = data.subscription.cmsAiCreditsMaxUsage;

    if (!totalCredits || totalCredits <= 0) return;

    const percentUsed = usedCredits / totalCredits;

    const percentDisplay = Math.round(percentUsed * 100);
    const remaining = Math.max(totalCredits - usedCredits, 0);

    // Persisted so a page reload doesn't repeat a warning within the same billing period
    const storageKey = `${STORAGE_KEY}:${userId}`;
    const period = data.subscription.currentTermStart;
    const warningLevels = readWarningLevels(storageKey, period);
    const markAsShown = (level: number) => {
      warningLevels.add(level);
      try {
        window.localStorage.setItem(
          storageKey,
          JSON.stringify({ period, levels: [...warningLevels] })
        );
      } catch {
        // Storage is unavailable: the warning may show again after a reload
      }
    };

    if (percentUsed >= 1 && !warningLevels.has(100)) {
      const hasOverageAllowance = maxCredits && maxCredits > totalCredits;

      if (hasOverageAllowance) {
        // Overages notification (error style)
        toggleNotification({
          type: 'danger',
          message: `You've used 100% of your AI credits. Overages are being applied.`,
          timeout: 5000,
        });
      } else {
        // No overages allowed - credits exhausted
        toggleNotification({
          type: 'danger',
          message: `You've exhausted your AI credits. No additional credits available.`,
          timeout: 5000,
        });
      }
      markAsShown(100);
    } else if (percentUsed >= 0.9 && percentUsed < 1 && !warningLevels.has(90)) {
      // 90% warning notification
      toggleNotification({
        type: 'warning',
        message: `You've used ${percentDisplay}% of your AI credits. ${remaining} remain.`,
        timeout: 5000,
      });
      markAsShown(90);
    } else if (
      percentUsed >= threshold &&
      percentUsed < 0.9 &&
      !warningLevels.has(Math.round(threshold * 100))
    ) {
      // Initial threshold warning (default 80%)
      toggleNotification({
        type: 'warning',
        message: `You've used ${percentDisplay}% of your AI credits. ${remaining} remain.`,
        timeout: 5000,
      });
      markAsShown(Math.round(threshold * 100));
    }

    // Reset warnings if usage drops significantly (e.g., below 70%)
    if (percentUsed < 0.7) {
      try {
        window.localStorage.removeItem(storageKey);
      } catch {
        // Storage is unavailable: nothing to reset
      }
    }
  }, [data, isLoading, error, threshold, toggleNotification, isAIEnabled, isAuthPage, userId]);
}
