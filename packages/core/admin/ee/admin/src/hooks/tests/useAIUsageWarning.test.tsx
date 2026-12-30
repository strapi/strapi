/* eslint-disable check-file/filename-naming-convention */
import { renderHook } from '@testing-library/react';
import { IntlProvider } from 'react-intl';

import { useAuth } from '../../../../../admin/src/features/Auth';
import { useGetAiUsageQuery } from '../../services/ai';
import { useAIAvailability } from '../useAIAvailability';
import { useAIUsageWarning } from '../useAIUsageWarning';

const baseAIUsageData = {
  subscription: {
    cmsAiEnabled: true,
    cmsAiCreditsBase: 1000,
    cmsAiCreditsMaxUsage: null,
  },
  cmsAiCreditsUsed: 800,
};

jest.mock('react-router-dom', () => {
  return {
    useLocation: jest.fn(() => ({
      pathname: '/',
    })),
  };
});

const toggleNotification = jest.fn();

jest.mock('../../../../../admin/src/features/Auth', () => ({
  useAuth: jest.fn((_name, selector) => selector({ user: { id: 1 } })),
}));

jest.mock('../../../../../admin/src/features/Notifications', () => {
  return {
    ...jest.requireActual('../../../../../admin/src/features/Notifications'),
    useNotification: jest.fn(() => ({
      toggleNotification,
    })),
  };
});

jest.mock('../../services/ai', () => ({
  useGetAiUsageQuery: jest.fn(() => ({
    data: baseAIUsageData,
    isLoading: false,
    error: null,
  })),
}));

jest.mock('../useAIAvailability', () => ({
  useAIAvailability: jest.fn(() => true),
}));

const setup = (threshold?: number) =>
  renderHook(() => useAIUsageWarning(threshold), {
    wrapper({ children }) {
      return <IntlProvider locale="en">{children}</IntlProvider>;
    },
  });

describe('useAIUsageWarning', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.localStorage.clear();
  });

  it('should not display notification when AI is not available', () => {
    // @ts-expect-error – mock
    useAIAvailability.mockImplementationOnce(() => false);

    setup();
    expect(toggleNotification).not.toHaveBeenCalled();
  });

  it('should not display notification when data is loading', () => {
    // @ts-expect-error – mock
    useGetAiUsageQuery.mockImplementationOnce(() => ({
      data: null,
      isLoading: true,
      error: null,
    }));

    setup();
    expect(toggleNotification).not.toHaveBeenCalled();
  });

  it('should not display notification when there is an error', () => {
    // @ts-expect-error – mock
    useGetAiUsageQuery.mockImplementationOnce(() => ({
      data: null,
      isLoading: false,
      error: 'API Error',
    }));

    setup();
    expect(toggleNotification).not.toHaveBeenCalled();
  });

  it('should not display notification when AI is not enabled in subscription', () => {
    // @ts-expect-error – mock
    useGetAiUsageQuery.mockImplementationOnce(() => ({
      data: {
        ...baseAIUsageData,
        subscription: {
          ...baseAIUsageData.subscription,
          cmsAiEnabled: false,
        },
      },
      isLoading: false,
      error: null,
    }));

    setup();
    expect(toggleNotification).not.toHaveBeenCalled();
  });

  it('should not display notification when total credits is 0 or negative', () => {
    // @ts-expect-error – mock
    useGetAiUsageQuery.mockImplementationOnce(() => ({
      data: {
        ...baseAIUsageData,
        subscription: {
          ...baseAIUsageData.subscription,
          cmsAiCreditsBase: 0,
        },
      },
      isLoading: false,
      error: null,
    }));

    setup();
    expect(toggleNotification).not.toHaveBeenCalled();
  });

  it('should display warning notification at default threshold (80%)', () => {
    // @ts-expect-error – mock
    useGetAiUsageQuery.mockImplementationOnce(() => ({
      data: {
        ...baseAIUsageData,
        cmsAiCreditsUsed: 800, // 80% of 1000
      },
      isLoading: false,
      error: null,
    }));

    setup();

    expect(toggleNotification).toHaveBeenCalledWith({
      type: 'warning',
      message: "You've used 80% of your AI credits. 200 remain.",
      timeout: 5000,
    });
  });

  it('should display warning notification at custom threshold (70%)', () => {
    // @ts-expect-error – mock
    useGetAiUsageQuery.mockImplementationOnce(() => ({
      data: {
        ...baseAIUsageData,
        cmsAiCreditsUsed: 700, // 70% of 1000
      },
      isLoading: false,
      error: null,
    }));

    setup(0.7);

    expect(toggleNotification).toHaveBeenCalledWith({
      type: 'warning',
      message: "You've used 70% of your AI credits. 300 remain.",
      timeout: 5000,
    });
  });

  it('should display warning notification at 90%', () => {
    // @ts-expect-error – mock
    useGetAiUsageQuery.mockImplementationOnce(() => ({
      data: {
        ...baseAIUsageData,
        cmsAiCreditsUsed: 900, // 90% of 1000
      },
      isLoading: false,
      error: null,
    }));

    setup();

    expect(toggleNotification).toHaveBeenCalledWith({
      type: 'warning',
      message: "You've used 90% of your AI credits. 100 remain.",
      timeout: 5000,
    });
  });

  it('should display danger notification when credits are exhausted (100%) with overages', () => {
    // @ts-expect-error – mock
    useGetAiUsageQuery.mockImplementationOnce(() => ({
      data: {
        ...baseAIUsageData,
        subscription: {
          ...baseAIUsageData.subscription,
          cmsAiCreditsMaxUsage: 1500, // Higher than base, allowing overages
        },
        cmsAiCreditsUsed: 1000, // 100% of 1000
      },
      isLoading: false,
      error: null,
    }));

    setup();

    expect(toggleNotification).toHaveBeenCalledWith({
      type: 'danger',
      message: "You've used 100% of your AI credits. Overages are being applied.",
      timeout: 5000,
    });
  });

  it('should display danger notification when credits are exhausted (100%) without overages', () => {
    // @ts-expect-error – mock
    useGetAiUsageQuery.mockImplementationOnce(() => ({
      data: {
        ...baseAIUsageData,
        cmsAiCreditsUsed: 1000, // 100% of 1000
      },
      isLoading: false,
      error: null,
    }));

    setup();

    expect(toggleNotification).toHaveBeenCalledWith({
      type: 'danger',
      message: "You've exhausted your AI credits. No additional credits available.",
      timeout: 5000,
    });
  });

  it('should display danger notification when credits are over 100%', () => {
    // @ts-expect-error – mock
    useGetAiUsageQuery.mockImplementationOnce(() => ({
      data: {
        ...baseAIUsageData,
        subscription: {
          ...baseAIUsageData.subscription,
          cmsAiCreditsMaxUsage: 1500, // Higher than base, allowing overages
        },
        cmsAiCreditsUsed: 1200, // 120% of 1000
      },
      isLoading: false,
      error: null,
    }));

    setup();

    expect(toggleNotification).toHaveBeenCalledWith({
      type: 'danger',
      message: "You've used 100% of your AI credits. Overages are being applied.",
      timeout: 5000,
    });
  });

  it('should not display notification when usage is below threshold', () => {
    // @ts-expect-error – mock
    useGetAiUsageQuery.mockImplementationOnce(() => ({
      data: {
        ...baseAIUsageData,
        cmsAiCreditsUsed: 500, // 50% of 1000
      },
      isLoading: false,
      error: null,
    }));

    setup();

    expect(toggleNotification).not.toHaveBeenCalled();
  });

  it('should handle remaining credits calculation correctly when used credits exceed total', () => {
    // @ts-expect-error – mock
    useGetAiUsageQuery.mockImplementationOnce(() => ({
      data: {
        ...baseAIUsageData,
        cmsAiCreditsUsed: 1200, // More than 1000 total
      },
      isLoading: false,
      error: null,
    }));

    setup();

    // Should still show the 100% notification
    expect(toggleNotification).toHaveBeenCalledWith({
      type: 'danger',
      message: "You've exhausted your AI credits. No additional credits available.",
      timeout: 5000,
    });
  });

  describe('across page reloads', () => {
    const loadPageWith = (cmsAiCreditsUsed: number, currentTermStart = '2026-01-01') => {
      // @ts-expect-error – mock
      useGetAiUsageQuery.mockImplementation(() => ({
        data: {
          subscription: { ...baseAIUsageData.subscription, currentTermStart },
          cmsAiCreditsUsed,
        },
        isLoading: false,
        error: null,
      }));

      const { unmount } = setup();
      unmount();
    };

    afterEach(() => {
      // @ts-expect-error – mock
      useGetAiUsageQuery.mockImplementation(() => ({
        data: baseAIUsageData,
        isLoading: false,
        error: null,
      }));
    });

    it.each([800, 900, 1000])(
      'should not repeat the warning for %s used credits after a reload',
      (used) => {
        loadPageWith(used);
        loadPageWith(used);

        expect(toggleNotification).toHaveBeenCalledTimes(1);
      }
    );

    it('should warn again when a higher threshold is crossed', () => {
      loadPageWith(800);
      loadPageWith(900);
      loadPageWith(1000);
      loadPageWith(1000);

      expect(toggleNotification).toHaveBeenCalledTimes(3);
    });

    it('should warn again in a new billing period', () => {
      loadPageWith(800, '2026-01-01');
      loadPageWith(800, '2026-02-01');

      expect(toggleNotification).toHaveBeenCalledTimes(2);
    });

    it('should warn again after usage drops below 70%', () => {
      loadPageWith(800);
      loadPageWith(100);
      loadPageWith(800);

      expect(toggleNotification).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['saving', 'setItem', 800],
      ['resetting', 'removeItem', 100],
    ] as const)('should not crash when %s the warnings throws', (_action, method, used) => {
      const spy = jest.spyOn(window.localStorage, method).mockImplementation(() => {
        throw new Error('Storage is unavailable');
      });

      expect(() => loadPageWith(used)).not.toThrow();
      expect(spy).toHaveBeenCalled();

      spy.mockRestore();
    });

    it('should keep the warnings of each user separate', () => {
      loadPageWith(800);

      // @ts-expect-error – mock
      useAuth.mockImplementationOnce((_name, selector) => selector({ user: { id: 2 } }));
      loadPageWith(800);

      expect(toggleNotification).toHaveBeenCalledTimes(2);
    });
  });
});
