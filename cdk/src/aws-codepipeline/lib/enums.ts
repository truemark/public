export enum NodePackageManager {
  NPM = 'npm',
  /**
   * @deprecated CdkPipeline has no default commands for yarn. Set the commands
   * property to use yarn.
   */
  YARN = 'yarn',
  PNPM = 'pnpm',
}
