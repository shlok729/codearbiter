import type { Language } from '@codearbiter/shared';

export interface LanguageAdapter {
  /** Name of the source file, as shown in compiler messages. */
  sourceFile: string;
  /** Compiles the source file in the working directory to `artifact`. */
  compileCommand: (artifact: string) => string[];
  /** Runs the artifact. */
  runCommand: (artifact: string) => string[];
}

export const LANGUAGES: Partial<Record<Language, LanguageAdapter>> = {
  CPP20: {
    sourceFile: 'main.cpp',
    compileCommand: (artifact) => [
      '/usr/bin/g++',
      '-std=c++20',
      '-O2',
      // Skips the dynamic loader, whose work would count as the program's CPU
      // time. See D22 in docs/engineering-decisions.md.
      '-static',
      '-s',
      '-fdiagnostics-color=never',
      '-fmax-errors=20',
      '-o',
      artifact,
      'main.cpp',
    ],
    runCommand: (artifact) => [artifact],
  },
};
