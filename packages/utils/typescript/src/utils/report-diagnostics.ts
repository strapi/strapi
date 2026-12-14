import type ts from 'typescript';

import { formatHost } from './format-host';
import { getTypeScript } from './lazy-typescript';

/**
 * Report one or several diagnostic to the console
 */
export const reportDiagnostics = (diagnostics: readonly ts.Diagnostic[] | ts.Diagnostic): void => {
  const tsApi = getTypeScript();

  const formattedDiagnostics = tsApi.formatDiagnosticsWithColorAndContext(
    Array.isArray(diagnostics) ? diagnostics : [diagnostics],
    formatHost
  );

  console.error(formattedDiagnostics);
  console.info(`Found ${(diagnostics as ts.Diagnostic[]).length} error(s).${tsApi.sys.newLine}`);
};
