// lasso's systemd units, rendered from deploy/host/*.service.in for the
// account lasso runs as.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { account } from "./settings.ts"

export const unit = (source: string, name: "lasso" | "lasso-tap" | "lasso-llm"): string =>
  readFileSync(join(source, "deploy/host", `${name}.service.in`), "utf8")
    .replaceAll("@USER@", account.user)
    .replaceAll("@HOME@", account.home)
    .replaceAll("@UID@", String(account.uid))
