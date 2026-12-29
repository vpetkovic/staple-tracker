export interface TypecheckProject {
  readonly name: string;
  readonly configFile: string;
  readonly includeRoots: readonly string[];
  readonly excludePrefixes: readonly string[];
}

export function computeProjectFingerprint(
  rootDir: string,
  project: TypecheckProject,
  buildInfoPath: string,
): string | null;
