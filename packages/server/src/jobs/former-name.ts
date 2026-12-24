// A job's script imports the SDK as "throne/jobs", or as "lasso/jobs" when it
// was written before throne had its name: a revision is never rewritten.

/** The packages the SDK is installed as. */
export const sdkPackages: ReadonlyArray<string> = ["throne", "lasso"]
/** The names a script imports it by. */
export const jobsModules: ReadonlyArray<string> = sdkPackages.map((name) => `${name}/jobs`)

/** The folders a built revision keeps the SDK in; one built before has only the former. */
export const sdkFolders: ReadonlyArray<string> = [".throne-sdk", ".lasso-sdk"]
/** What starts a revision, newest name first. */
export const starterFiles: ReadonlyArray<string> = [".throne-start.ts", ".lasso-start.ts"]
/** What says a revision was built, and with which lock. */
export const builtMarks: ReadonlyArray<string> = [".throne-built", ".lasso-built"]
