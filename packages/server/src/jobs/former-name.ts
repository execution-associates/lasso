// A job's script imports the SDK as "throne/jobs", or as "lasso/jobs" when it
// was written before throne had its name: a revision is never rewritten, nor
// is its lock, which names the SDK's package and folder. So a revision's
// folder keeps the names it has always had, and "throne" is led to the same
// SDK beside them. The release before runs a folder made by this one, too.

/** The package and folder the SDK is installed from, as every lock has them. */
export const sdkPackage = "lasso"
export const sdkFolder = ".lasso-sdk"
/** What starts a revision, and what says it was built. */
export const starterFile = ".lasso-start.ts"
export const builtMark = ".lasso-built"

/** The names a script imports the SDK's package by. */
export const sdkNames: ReadonlyArray<string> = ["throne", sdkPackage]
export const jobsModules: ReadonlyArray<string> = sdkNames.map((name) => `${name}/jobs`)
