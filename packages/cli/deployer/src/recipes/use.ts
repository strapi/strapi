import { getDeployer } from '../deployer';

/**
 * Registers a recipe once per deployer, even when several files import it.
 */
export const runRecipeOnce = (name: string, register: () => void) => {
  const deployer = getDeployer();

  if (deployer.imported.has(name)) {
    return;
  }

  deployer.imported.add(name);
  const previousSource = deployer.currentSource;
  deployer.currentSource = name;

  try {
    register();
  } finally {
    deployer.currentSource = previousSource;
  }
};
