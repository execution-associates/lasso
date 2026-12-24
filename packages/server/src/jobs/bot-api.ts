// Bots' jobs as actions (/api/bot-jobs… and the tools of the same names): a
// bot's jobs, each a job here that fires the bot (bot-target.ts), in the
// shape the bot's own job_* tools give them, checked as those check them (a
// schedule's zone, a one-off's time). The bot's Jobs tab is these.
import {
  ApiError,
  CreateJobRequest,
  PreviewRequest,
  type Store as ChatStore,
  UpdateJobRequest,
} from "@throne/chat-server"
import { Schema } from "effect"
import { action, ActionError, type ThroneAction } from "../actions.ts"

const S = Schema

const answered =
  <A, R>(run: (args: A) => Promise<R>) =>
  async (args: A): Promise<R> => {
    try {
      return await run(args)
    } catch (error) {
      if (error instanceof ApiError) throw new ActionError(error.message, error.status, error.code)
      throw error
    }
  }

export function botJobActions(deps: {
  readonly chat: () => ChatStore
}): ReadonlyArray<ThroneAction> {
  const jobs = () => deps.chat().jobs
  const botId = async (bot: string) => (await deps.chat().botByName(bot)).id
  const Bot = S.String.annotate({ description: "The bot's name." })
  const Job = S.String.annotate({ description: "The job's id, or its name among the bot's jobs." })
  return [
    action({
      name: "list_bot_jobs",
      description:
        "A bot's jobs: prompts it is handed on a schedule (cron in a zone, or once at once_at), and watches (a command run in its folder, whose output it is handed when there is any). Each is a job of throne's Jobs whose runs are its firings.",
      method: "GET",
      path: "bot-jobs/:bot",
      input: S.Struct({ bot: Bot }),
      run: answered(async ({ bot }) => ({ jobs: await jobs().list(await botId(bot)) })),
    }),
    action({
      name: "create_bot_job",
      description:
        "Make a bot's job: a prompt (message) on a cron read in time_zone, or once at once_at; with a command, a watch. Its runs are a job of throne's Jobs, named <bot>.<name>.",
      method: "POST",
      path: "bot-jobs/:bot",
      input: S.Struct({ bot: Bot, ...CreateJobRequest.fields }),
      status: 201,
      run: answered(async ({ bot, ...req }) => ({
        job: await jobs().create(await botId(bot), req, "owner"),
      })),
    }),
    action({
      name: "update_bot_job",
      description:
        "Change a bot's job: its prompt, schedule (cron, or once_at for a one-off; setting one clears the other), zone, command or whether it is on.",
      method: "PATCH",
      path: "bot-jobs/:bot/:job",
      input: S.Struct({ bot: Bot, job: Job, ...UpdateJobRequest.fields }),
      run: answered(async ({ bot, job, ...patch }) => ({
        job: await jobs().update(await botId(bot), job, patch),
      })),
    }),
    action({
      name: "delete_bot_job",
      description: "Delete a bot's job, and what it had queued for the bot.",
      method: "DELETE",
      path: "bot-jobs/:bot/:job",
      input: S.Struct({ bot: Bot, job: Job }),
      run: answered(async ({ bot, job }) => {
        await jobs().delete(await botId(bot), job)
        return { deleted: true }
      }),
    }),
    action({
      name: "run_bot_job",
      description: "Fire a bot's job now, whatever its schedule: a run of it (run_id).",
      method: "POST",
      path: "bot-jobs/:bot/:job/run",
      input: S.Struct({ bot: Bot, job: Job }),
      status: 202,
      run: answered(async ({ bot, job }) => await jobs().runNow(await botId(bot), job)),
    }),
    action({
      name: "preview_bot_job_schedule",
      description:
        "The next fire times of a schedule not saved yet: a cron read in time_zone, or a one-off's once_at.",
      method: "POST",
      path: "bot-job-schedule",
      input: PreviewRequest,
      run: answered(async (r) => jobs().preview(r.cron, r.time_zone, r.count, r.once_at)),
    }),
  ]
}
