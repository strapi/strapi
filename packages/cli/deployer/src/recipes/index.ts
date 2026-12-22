import { registerCommonRecipe } from './common';
import { registerStrapiRecipe } from './strapi';
import { runRecipeOnce } from './use';

/**
 * Registers the Strapi recipe, and the common release flow it builds on. The loader calls this
 * before it reads a deploy file, so the deploy file can override any default.
 */
export const loadStrapiRecipe = () => runRecipeOnce('recipe/strapi', registerStrapiRecipe);

/**
 * Registers the common release flow alone, without the Strapi tasks. For tests.
 */
export const loadCommonRecipe = () => runRecipeOnce('recipe/common', registerCommonRecipe);
