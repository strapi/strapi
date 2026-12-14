import os from 'node:os';
import { identity } from 'lodash';
import type ts from 'typescript';

export const formatHost: ts.FormatDiagnosticsHost = {
  getCanonicalFileName: identity,
  getCurrentDirectory: () => process.cwd(),
  getNewLine: () => os.EOL,
};
