import { describe, expect, it, vi } from 'vitest';
import createValidationService from '../validation';
import {
  ERRORS,
  DEFAULT_NUMBER_OF_WORKFLOWS,
  DEFAULT_STAGES_PER_WORKFLOW,
} from '../../constants/workflows';

/**
 * Creates the real validation service against a mutable license feature. The workflow and stage
 * counts are the only stubbed data sources, and `countWorkflows` can be re-mocked per test.
 */
const createWith = (initialFeature: unknown, { workflows = 0, stages = 0 } = {}) => {
  const license = { feature: initialFeature };
  const countWorkflows = vi.fn().mockResolvedValue(workflows);
  const services: Record<string, unknown> = {
    workflows: { count: countWorkflows },
    stages: { count: vi.fn().mockResolvedValue(stages) },
  };

  const strapi = {
    plugin: () => ({ service: (name: string) => services[name] }),
    ee: {
      features: {
        get: (name: string) => (name === 'review-workflows' ? license.feature : undefined),
      },
    },
  } as any;

  return { validation: createValidationService({ strapi }), license, countWorkflows };
};

// The license stores the review workflows limits under `options`, as the entitlements code
// and the admin `useLicenseLimits` hook read them.
const featureWith = (options?: Record<string, unknown>) => ({
  name: 'review-workflows',
  ...(options && { options }),
});

const stagesOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ name: `Stage ${index + 1}` }));

describe('review-workflows validation service', () => {
  it('reads the license limits', () => {
    const { validation } = createWith(featureWith({ numberOfWorkflows: 2, stagesPerWorkflow: 3 }));

    expect(validation.getLimits()).toEqual({ numberOfWorkflows: 2, stagesPerWorkflow: 3 });
  });

  it('uses a license limit above the default and defaults a negative one', () => {
    const { validation } = createWith(
      featureWith({ numberOfWorkflows: 500, stagesPerWorkflow: -1 })
    );

    expect(validation.getLimits()).toEqual({ numberOfWorkflows: 500, stagesPerWorkflow: 200 });
  });

  describe('a license limit below the default', () => {
    const feature = featureWith({ numberOfWorkflows: 3, stagesPerWorkflow: 5 });

    it('allows workflows up to the license limit', async () => {
      const { validation } = createWith(feature, { workflows: 2 });

      await expect(validation.validateWorkflowCount(1)).resolves.toBeUndefined();
    });

    it('rejects a workflow beyond the license limit', async () => {
      const { validation } = createWith(feature, { workflows: 3 });

      await expect(validation.validateWorkflowCount(1)).rejects.toThrow(ERRORS.WORKFLOWS_LIMIT);
    });

    it('rejects a workflow with more stages than the license limit', () => {
      const { validation } = createWith(feature);

      expect(() => validation.validateWorkflowStages(stagesOf(5))).not.toThrow();
      expect(() => validation.validateWorkflowStages(stagesOf(6))).toThrow(ERRORS.STAGES_LIMIT);
    });

    it('is read from a numeric string', async () => {
      const { validation, countWorkflows } = createWith(
        featureWith({ numberOfWorkflows: '3', stagesPerWorkflow: '5' })
      );

      countWorkflows.mockResolvedValue(2);
      await expect(validation.validateWorkflowCount(1)).resolves.toBeUndefined();

      countWorkflows.mockResolvedValue(3);
      await expect(validation.validateWorkflowCount(1)).rejects.toThrow(ERRORS.WORKFLOWS_LIMIT);

      expect(() => validation.validateWorkflowStages(stagesOf(5))).not.toThrow();
      expect(() => validation.validateWorkflowStages(stagesOf(6))).toThrow(ERRORS.STAGES_LIMIT);
    });
  });

  describe.each([
    ['the feature has no options', featureWith()],
    ['the options omit the limits', featureWith({})],
    ['the feature is not in the license', undefined],
    ['the limits are null', featureWith({ numberOfWorkflows: null, stagesPerWorkflow: null })],
    ['the limits are empty strings', featureWith({ numberOfWorkflows: '', stagesPerWorkflow: '' })],
    [
      'the limits are not numbers',
      featureWith({ numberOfWorkflows: 'abc', stagesPerWorkflow: 'abc' }),
    ],
    ['the limits are NaN', featureWith({ numberOfWorkflows: NaN, stagesPerWorkflow: NaN })],
    ['the limits are 0', featureWith({ numberOfWorkflows: 0, stagesPerWorkflow: 0 })],
    ['the limits are negative', featureWith({ numberOfWorkflows: -1, stagesPerWorkflow: -1 })],
  ])('falls back to the default when %s', (_, feature) => {
    it('for the limits', () => {
      const { validation } = createWith(feature);

      expect(validation.getLimits()).toEqual({
        numberOfWorkflows: DEFAULT_NUMBER_OF_WORKFLOWS,
        stagesPerWorkflow: DEFAULT_STAGES_PER_WORKFLOW,
      });
    });

    it('for workflows', async () => {
      const { validation, countWorkflows } = createWith(feature);

      countWorkflows.mockResolvedValue(DEFAULT_NUMBER_OF_WORKFLOWS - 1);
      await expect(validation.validateWorkflowCount(1)).resolves.toBeUndefined();

      countWorkflows.mockResolvedValue(DEFAULT_NUMBER_OF_WORKFLOWS);
      await expect(validation.validateWorkflowCount(1)).rejects.toThrow(ERRORS.WORKFLOWS_LIMIT);
    });

    it('for stages', () => {
      const { validation } = createWith(feature);

      expect(() =>
        validation.validateWorkflowStages(stagesOf(DEFAULT_STAGES_PER_WORKFLOW))
      ).not.toThrow();
      expect(() =>
        validation.validateWorkflowStages(stagesOf(DEFAULT_STAGES_PER_WORKFLOW + 1))
      ).toThrow(ERRORS.STAGES_LIMIT);
    });
  });

  describe('a license limit above the default', () => {
    const feature = featureWith({ numberOfWorkflows: 200_000, stagesPerWorkflow: 200_000 });

    it('is applied in full for workflows', async () => {
      const { validation, countWorkflows } = createWith(feature);

      countWorkflows.mockResolvedValue(DEFAULT_NUMBER_OF_WORKFLOWS);
      await expect(validation.validateWorkflowCount(1)).resolves.toBeUndefined();

      countWorkflows.mockResolvedValue(199_999);
      await expect(validation.validateWorkflowCount(1)).resolves.toBeUndefined();

      countWorkflows.mockResolvedValue(200_000);
      await expect(validation.validateWorkflowCount(1)).rejects.toThrow(ERRORS.WORKFLOWS_LIMIT);
    });

    it('is applied in full for stages', () => {
      const { validation } = createWith(feature);

      expect(() =>
        validation.validateWorkflowStages(stagesOf(DEFAULT_STAGES_PER_WORKFLOW + 1))
      ).not.toThrow();
      expect(() => validation.validateWorkflowStages(stagesOf(200_000))).not.toThrow();
      expect(() => validation.validateWorkflowStages(stagesOf(200_001))).toThrow(
        ERRORS.STAGES_LIMIT
      );
    });
  });

  describe('a license that changes after boot', () => {
    it('applies a license upgrade without a restart', async () => {
      const { validation, license } = createWith(featureWith({ numberOfWorkflows: 2 }), {
        workflows: 2,
      });
      await expect(validation.validateWorkflowCount(1)).rejects.toThrow(ERRORS.WORKFLOWS_LIMIT);

      // The registry license replaces the boot license (`ee.update`)
      license.feature = featureWith({ numberOfWorkflows: 3 });

      await expect(validation.validateWorkflowCount(1)).resolves.toBeUndefined();
    });

    it('applies a license downgrade without a restart', async () => {
      const { validation, license } = createWith(featureWith({ numberOfWorkflows: 3 }), {
        workflows: 2,
      });
      await expect(validation.validateWorkflowCount(1)).resolves.toBeUndefined();

      license.feature = featureWith({ numberOfWorkflows: 2 });

      await expect(validation.validateWorkflowCount(1)).rejects.toThrow(ERRORS.WORKFLOWS_LIMIT);
    });

    it('applies a changed stage limit without a restart', () => {
      const { validation, license } = createWith(featureWith({ stagesPerWorkflow: 10 }));
      expect(() => validation.validateWorkflowStages(stagesOf(5))).not.toThrow();

      license.feature = featureWith({ stagesPerWorkflow: 3 });
      expect(() => validation.validateWorkflowStages(stagesOf(5))).toThrow(ERRORS.STAGES_LIMIT);

      license.feature = featureWith({ stagesPerWorkflow: 10 });
      expect(() => validation.validateWorkflowStages(stagesOf(5))).not.toThrow();
    });
  });
});
