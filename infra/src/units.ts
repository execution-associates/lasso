// lasso's systemd units, rendered from deploy/host/*.service.in for the
// account lasso runs as and where it is installed.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { account, installDir } from "./settings.ts"

/** `units` is the folder of templates infra/src/stage.ts exported from git, not the checkout's. */
export const unit = (units: string, name: "lasso" | "lasso-tap" | "lasso-llm"): string =>
  readFileSync(join(units, `${name}.service.in`), "utf8")
    .replaceAll("@HOME@/.local/share/lasso/", `${installDir}/`)
    .replaceAll("@USER@", account.user)
    .replaceAll("@HOME@", account.home)
    .replaceAll("@UID@", String(account.uid))
