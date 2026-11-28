# Spike: ovnfs and jj as a replacement for git worktrees

Measured on 2026-11-28. Question: should a tool that runs many parallel coding
agents on one repository give each agent an ovnfs checkout, a jj workspace, or
a git worktree?

Short answer: keep git worktrees as the default. ovnfs creates a checkout in
60 ms and 0.6 MB, and shares `node_modules` without copying, but one daemon
crash loses recent writes in every checkout and kills every agent's working
directory, and any dependency install or build in the source folder removes
files from every open checkout. Offer ovnfs as an opt-in for short, disposable
work, under the rules at the end.

## Setup

- One isb VM (`type: vm`, `images:ubuntu/24.04/cloud`, 8 vCPU, 16 GB, 40 GiB
  ext4 root, kernel 6.8.0-149), label `owner=ovnfs-spike`, nothing mounted from
  the host, deleted afterwards (`isb ls --label owner=ovnfs-spike` is empty).
- ovnfs **v0.11.0** (go1.27.3), installed with the README's
  `curl -fsSL https://stencil.so/ovnfs.sh | sh`. The brief said v0.2.x; the
  installer's "latest" is 0.11.0 and that is what every number here is from.
- jj 0.47.1, git 2.43.0, bun 1.4.5, fuse3 3.14.0.
- Repository: `https://github.com/execution-associates/lasso` at `97c9d1b4`
  (v8.13.0), cloned inside the VM to `~/src/lasso`.
- The VM has isb's default I/O caps (128 MiB/s read, 64 MiB/s write). Timings
  of the same command varied by up to 1.7x between runs (a `vite build` in a
  checkout took 25.6 s once and 36.7 s after a reboot). Treat differences
  under about 30% as noise; the large ratios are real.

### Install notes

| Tool                  | Needed root     | Notes                                                                          |
| --------------------- | --------------- | ------------------------------------------------------------------------------ |
| ovnfs                 | no              | 19.7 MB static binary into `~/.local/bin`, SHA-256 checked, 2.1 s              |
| fuse3 / `fusermount3` | no              | already in the cloud image; `fuse` is built into the kernel, no module to load |
| git, unzip, jq, bc    | yes (`apt-get`) | the image has no git                                                           |
| jj                    | no              | release tarball into `~/.local/bin`                                            |
| bun                   | no              | `curl -fsSL https://bun.sh/install \| bash`                                    |

Nothing failed. The daemon starts by itself on the first `ovnfs` command and
mounts one FUSE filesystem at `~/checkouts`
(`fuse.ovnfs rw,nosuid,nodev,noatime,user_id=1000,group_id=1001,default_permissions`).
State is in `~/.local/state/ovnfs`.

### The repository

|                                                                        | Files  | Size   |
| ---------------------------------------------------------------------- | ------ | ------ |
| Tracked working tree                                                   | 1,299  | 87 MB  |
| `.git`                                                                 |        | 121 MB |
| `src/web/node_modules` after `bun install` (751 packages, 10.4 s cold) | 31,669 | 584 MB |
| Working tree with `node_modules`                                       | 32,968 | 670 MB |

## Results

"Folder" is the original clone. All creates are from a warm page cache.

| Operation                     | git worktree                                                           | jj workspace                                                          | ovnfs checkout                                                                         |
| ----------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Create one (5 runs)           | 0.66 to 0.77 s                                                         | 0.86 to 1.26 s                                                        | 0.054 to 0.070 s warm (one run 0.318 s); 0.51 to 0.69 s when it also starts the daemon |
| Create one, jj-colocated repo | n/a                                                                    | same                                                                  | 1.18 to 1.59 s (it runs `jj workspace add`)                                            |
| Create 10 in a row            | 7.0 s                                                                  | 15.7 s                                                                | 0.73 s (jj repo: 16.3 s)                                                               |
| Create 10 in parallel         | 18.2 s                                                                 | 40.6 s, 7 "Concurrent modification detected, resolving automatically" | 0.14 s (jj repo: 3.8 s)                                                                |
| `node_modules` after create   | absent                                                                 | absent                                                                | present, the folder's own files, nothing copied                                        |
| `bun install` to get it       | 0.6 s, 11.9 MB real disk (hardlinks from bun's cache, same filesystem) | 0.43 s, same                                                          | not needed; if forced, 34.8 s and 583 MiB (see hazard a)                               |
| Disk per checkout             | 87 MB + 12 MB                                                          | 87 MB + 12 MB                                                         | 0.6 MB after editing 5 files (30 MB for 50); 3.9 MB each in a jj repo (97.7 MB for 25) |
| `git status`                  | 0.45 s first run                                                       | 0.52 s (`jj st` 0.08 s)                                               | 0.25 to 0.38 s (`jj st` 0.60 s); folder itself 0.016 s                                 |
| `bunx tsc -b` in `src/web`    | 25.7 s (folder 20.3 to 21.7 s)                                         | as worktree                                                           | 23.4 to 26.7 s                                                                         |
| 4 `tsc -b` at once            | 26.4 s                                                                 | as worktree                                                           | 57.9 s                                                                                 |
| `bunx vite build`             | folder 20.3 s                                                          | as worktree                                                           | 25.6 s                                                                                 |
| Create 2,000 small files      | 0.17 s (ext4)                                                          | as worktree                                                           | 3.96 s                                                                                 |
| Remove 10                     | 25.9 s with `node_modules` (`git worktree remove --force`)             | 3.8 s without (`jj workspace forget` + `rm -rf`)                      | 0.62 s in a row, 0.16 s in parallel (jj repo: 2.3 s)                                   |
| Branch                        | its own                                                                | its own change                                                        | a private copy of the folder's branch (`main`)                                         |
| Survives a VM reboot          | yes                                                                    | yes                                                                   | yes after a clean shutdown; the mount is empty until an `ovnfs` command runs           |

Commands behind the rows:

```sh
git worktree add -b wtN ~/wt/wtN            # then: cd src/web && bun install --frozen-lockfile
jj workspace add --name wsN ~/jjws/wsN
ovnfs new --name NAME                        # prints /home/ubuntu/checkouts/NAME
for i in $(seq 1 10); do ovnfs new --name p$i >/dev/null & done; wait
cd CHECKOUT/src/web && bunx tsc -b
du -sk ~/.local/state/ovnfs                  # disk; df before/after for the hardlinked install
```

What the numbers say:

- ovnfs creates a checkout 10 times faster than `git worktree add` and uses
  about 1/160 of the disk. In a jj repository that advantage is gone: a create
  takes as long as `jj workspace add`, because it is one.
- The `node_modules` saving is small on one filesystem. bun hardlinks from its
  cache, so a worktree's install is 0.6 s and 12 MB. It is large where the
  cache is on another filesystem and bun copies, which is how lasso's dev
  containers are laid out today (a bun cache volume beside a bind-mounted
  worktree, 30 to 40 s per new worktree by the project's own notes). That
  layout was not measured here.
- Reads through FUSE cost 15 to 25% for one `tsc`, and 2.2x for four at once:
  every checkout goes through one daemon. Small-file creates are 23x slower.
- The daemon stayed small: RSS 22.7 MiB with no checkouts, 50.9 MiB with 50
  open, 54.7 MiB after four parallel `tsc` runs, 13 to 21 file descriptors.
  One exception: after a full `bun install` inside a checkout its Go heap held
  250 MB.

### Isolation, diff, apply, land

Two checkouts and the folder each appended a different line to `NOTICE`; one
checkout added a file. Each saw only its own line; the added file was absent
from the other two. A folder edit made after a checkout opened did not show in
that checkout.

| Command                                          | Result                                                                                                                                                     |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ovnfs diff iso-a`                               | `M NOTICE`, `A new-a.txt`; `-p` prints a git-format patch                                                                                                  |
| `ovnfs apply c-clean --dry-run`                  | lists `M LICENSE`, writes nothing, exit 0                                                                                                                  |
| `ovnfs apply c-clean`                            | folder gets the edit as an uncommitted change; a second apply says "nothing to apply"                                                                      |
| `ovnfs apply iso-a --dry-run` (conflict)         | "marked NOTICE: changed on both sides", exit 1, nothing written                                                                                            |
| `ovnfs apply iso-a --atomic`                     | "nothing written: 1 path conflicts", exit 1                                                                                                                |
| `ovnfs apply iso-a`                              | writes `new-a.txt`, puts `<<<<<<< folder` / `>>>>>>> checkout iso-a` markers in the folder's `NOTICE`, exit 1; after resolving, apply reports nothing left |
| `ovnfs pull iso-b`                               | the same conflict, with the markers in the checkout instead of the folder                                                                                  |
| `ovnfs land land1` with an uncommitted edit      | refused; `--skip-dirty` fast-forwards the folder's `main` to the checkout's commit and leaves the edit in the checkout                                     |
| `ovnfs land land2`, folder's branch had advanced | refused; `--rebase` replays it in isolation, and stops when the replay conflicts                                                                           |
| `ovnfs land land3 --rebase`, no overlap          | lands as a new commit id on `main`                                                                                                                         |

Two things to note. `land` moves the folder's checked-out branch, which in a
repository that publishes `main` on commit is the wrong default for agent
work; `ovnfs apply NAME --branch BRANCH` brings the commits as a separate
branch instead. And after `land --rebase` the checkout still counts as holding
unlanded commits (the originals), so `ovnfs rm` refuses it until `--force`.

### jj

`jj git init --colocate` took 0.77 s. After it, each `ovnfs new` made a jj
workspace named after the checkout, sharing the folder's repository and one
operation log:

```
default (current): . szzrswqr d571380a (empty) (no description set)
j1: ../../.local/state/ovnfs/jj/j1 wsqpmsxu c7689a52 (empty) (no description set)
j2: ../../.local/state/ovnfs/jj/j2 xrtknppr d7380ba1 (empty) (no description set)
```

A change described in `j1` (`jj describe -m "j1: edit NOTICE"`) showed at once
in `jj log` from `j2` and from the folder as `j1@`, and `jj diff -r j1@ --stat`
from `j2` listed its two files, while `j2`'s own files were unchanged. The
operation log in the folder recorded every checkout's commands.

What does not fit together:

- The workspace paths jj records (`~/.local/state/ovnfs/jj/NAME`) do not
  exist; ovnfs moves `.jj` into the checkout afterwards.
- A checkout has two unconnected histories. Its `.git` is ovnfs's private git
  directory, which jj does not use: after the jj commit, `git log` in the
  checkout still showed the old head and `git status` showed the files as
  uncommitted.
- `ovnfs land` sees only the private git directory. For a checkout whose work
  was committed with jj it answered "holds no commit beyond main". `ovnfs
  apply` works, on files.
- jj commits made in a checkout are written straight into the folder's
  repository. A bookmark created in `j1` was a git branch in the folder after
  the next jj command there. So jj work needs no landing and survives `ovnfs
  rm`, and also is not isolated from the shared repository.
- `ovnfs rm` forgot the workspace and kept the described commit. An edit made
  after the last jj command, never snapshotted, was discarded with the
  checkout.

Plain `jj workspace add` costs the same as a git worktree: about 1 s, 87 MB,
no `node_modules`.

## Hazards, reproduced

### a. Dependency install in the folder while checkouts are open

Two checkouts open, `bunx tsc -b` running in one.

- `bun add is-odd` in the folder: the running `tsc` finished (exit 0). The new
  package did not appear in either checkout, and each lost 4 files of
  `node_modules` (31,671 to 31,667).
- `bun add -d typescript@5.8.3` in the folder (replacing one package): the
  running `tsc` finished (exit 0, it had its files loaded). Afterwards
  `node_modules/typescript` was gone from both checkouts and
  `node_modules/.bin/tsc` was a dangling symlink. `bun run typecheck` failed
  with `tsc: command not found`. `bunx tsc -b` exited 0, because bunx
  downloaded TypeScript 7.0.2 and ran that against a project pinned to `~6`:
  a pass from the wrong compiler, with no warning.
- `rm -rf node_modules && bun install` in the folder: `node_modules` vanished
  from every open checkout (0 entries). A `tsc` started 2 s before failed in
  5.7 s with 25 errors (`Cannot find global type 'Array'`); one started 10 s
  before ran its full 22.8 s and exited 2 with `Cannot find type definition
  file for 'node'`.
- Recovery is a `bun install` inside each checkout: 34.8 s and 583 MiB of
  ovnfs state per checkout (no hardlinks through FUSE), against 0.6 s and
  12 MB for a worktree. Or remove and recreate the checkouts.

### b. Builds in the folder and in a checkout

- `vite build` in the folder and in a checkout at the same time, three rounds:
  both exited 0 every time, 273 files in each `dist`. Vite reads no earlier
  output, so nothing collided.
- A checkout that had not built saw the folder's `dist` (273 files) when it
  opened. After the next `vite build` in the folder, its `src/web/dist` was
  empty. Anything in that checkout that reads `dist` (lasso's `go build`
  embeds it) then fails until the checkout builds its own.
- Not reproduced: a compiler with an incremental cache (cargo, Go) losing an
  artifact mid-build. No such toolchain was installed.

### c. Killing the daemon

`kill -9` of the daemon with a process reading and writing in a checkout, a
`tail -f`, and a shell whose cwd was the checkout:

- Every access returned `Transport endpoint is not connected` (errno 107):
  reads, writes, `ls` of the cwd, `ls ~/checkouts`. `tail -f` exited.
- `ovnfs start` remounted in 1.0 s and listed both checkouts. The processes
  that were running did not recover: their descriptors and cwd stayed dead
  after the restart. Every agent has to be restarted.
- Uncommitted work, with default settings:
  - files written 2 s or more before the kill and then left alone: kept;
  - files written in the last second: lost, including an 8 MB file;
  - a file appended to every 0.25 s for 20 s: lost entirely (0 of 77 lines),
    whether the writer called `fsync`, only flushed, or closed and reopened
    the file for every line;
  - commits: kept (the private git directory is on disk). But a commit made
    just before the kill came back with its working-tree file reverted:
    `git status` showed the committed file as modified, with the old content.
    A following `git commit -a` would undo the agent's own change.
- With `OVNFS_FSYNC=1`: the fsynced file kept all its lines; the other two and
  a one-shot write in the last second were lost.
- With `OVNFS_MEMORY=0`: everything was kept, including the last-second write.
  2,000 small-file creates took 3.93 s against 3.96 s with the default, so no
  cost showed at this size.
- `SIGTERM`: clean. A write made just before it survived.
- `ovnfs stop` while a process sits in the mount fails ("Device or resource
  busy ... stop again to force"); the second `stop` forces it. `ovnfs restart`
  fails the same way and leaves the old daemon running, so on Linux the
  daemon cannot be upgraded while any agent is inside a checkout.

### d. `rm` with unsaved work

- Uncommitted edits and new files: `ovnfs rm d1` printed `removed d1`, exit 0,
  no question. The work is gone.
- A commit nothing else reaches: `ovnfs rm d2` refused (exit 1), naming the
  commit; `--force` discards it.
- `ovnfs prune . --idle 1s` removed that same checkout without checking. The
  commit was then gone from the folder's repository too
  (`fatal: Not a valid object name`).
- `ovnfs run -- CMD` removes its checkout at the end, commits included.

### Running an agent in a checkout: what it can still reach

A process whose cwd is a checkout, same user as the daemon:

1. read any file of that user by absolute path (`~/.ssh/...`);
2. read the folder's `.env` through the checkout (class `local`, served live);
3. write into the source folder by absolute path;
4. write to the folder through a symlink it creates in the checkout (the
   folder's `README.md` changed, the checkout's did not);
5. write into a sibling checkout through `../other`;
6. write the checkout's own git directory, which is outside the checkout, in
   `~/.local/state/ovnfs/git/NAME`;
7. run git against the folder's repository;
8. with jj, write the shared repository directly;
9. reach the daemon's admin socket: `ovnfs rm` or `prune` any checkout of any
   folder.

Writes inside the checkout do stay there: appending to a file in
`node_modules` and `rm -rf node_modules/react` changed only that checkout.

The reverse limit also holds. The mount belongs to one uid without
`allow_other`: `sudo ls CHECKOUT` and `sudo -u nobody ls CHECKOUT` both
returned `Permission denied`. A sandbox that runs the agent as another user,
or a container expected to bind-mount the checkout, cannot see it as it is.

### Other things that bite at dozens of checkouts a day

- No leftover mounts. There is one mount for all checkouts; after `kill -9` a
  dead mount entry stays until `ovnfs start`, which replaces it. After
  removing everything, state was 1.7 MB.
- Reboot (`systemctl reboot`, a clean shutdown): no daemon and an empty
  `~/checkouts` until the first `ovnfs` command, 0.66 s. Then all 50 checkouts
  were back with their uncommitted edits (50 of 50) and commits. An agent
  resumed into its old cwd before that command finds nothing there.
- Cleanup: `ovnfs prune DIR --idle DUR` removed 50 checkouts in 1.0 s. It does
  not protect commits (hazard d). `ovnfs rm NAME` does. Each checkout also
  adds a git remote `ovnfs/NAME` to the folder's repository through
  `.git/ovnfs-remotes` and an `include.path` in `.git/config`; the remotes
  went away with the checkouts, the include line stayed.
- Checkout names are global across folders, one flat namespace under one
  mount.
- File watching works: an edit in a checkout produced an inotify event
  (bun `fs.watch`).
- The installer fetches whatever is latest. It gave 0.11.0 where 0.2.x was
  expected.

## Recommendation

**Default: git worktree.** It costs 0.7 s and 87 MB, plus 0.6 s and 12 MB for
`node_modules` when bun's cache is on the same filesystem. Each worktree is
ordinary files: a crash loses nothing, any user or container can mount it, and
nothing another agent or the main folder does can remove its dependencies.

**jj workspace: only if the repository moves to jj.** Same cost as a worktree.
What it adds is the shared operation log and seeing every agent's change from
anywhere, not speed or disk.

**ovnfs: opt-in, for disposable work.** Review of a revision, a test run, a
quick experiment, many short-lived checkouts: the cases where 60 ms and 0.6 MB
matter and losing the checkout costs little. Not for long agent sessions, and
not combined with jj, where it is no faster than a jj workspace and leaves two
histories in each checkout.

Rules a tool must enforce to use ovnfs:

1. **Freeze the folder while any checkout is open.** No dependency install, no
   build, no deleting of ignored directories in the source folder. To change
   dependencies: close every checkout, install, reopen. Enforce it with a lock
   the install task takes, not with a note.
2. **Run the daemon as a supervised unit with `memory: 0`**
   (`OVNFS_MEMORY=0`) and `OVNFS_IDLE_EXIT=0`, started at boot before any
   agent resumes. Never `kill -9` it.
3. **Treat a daemon exit as the death of every agent in a checkout.** Detect
   errno 107, restart the daemon, then restart each agent process; do not
   retry in place. After a crash run `git status` in each checkout before
   letting an agent commit.
4. **Stop or restart the daemon only with no process inside the mount.** That
   includes upgrades. Pin the ovnfs version; never run `ovnfs update` or the
   installer unpinned.
5. **Remove with `ovnfs rm NAME` only, never `prune` or `run`, for a checkout
   that may hold work.** Before it, require an empty `ovnfs diff NAME`; treat
   a refusal as unlanded commits; use `--force` only after confirming a branch
   of the folder holds the change.
6. **Bring work back with `ovnfs apply NAME --branch BRANCH`,** not `land`,
   so the folder's checked-out branch never moves under the person using it.
   Have the agent create its own branch in the checkout first; it starts on a
   private copy of the folder's branch.
7. **Sandbox the agent separately.** ovnfs isolates files inside the checkout
   and nothing else. The sandbox needs the checkout path and its git
   directory under the ovnfs state, must run as the daemon's uid, and must
   not expose the admin socket, the source folder or sibling checkouts.
8. **Run project scripts, not `bunx`,** in a checkout, so a missing dependency
   fails instead of being fetched at another version.
9. **Keep ovnfs state on the same volume as the repository.** Give every
   checkout a unique name across all repositories.

## Not tested

- ovnfs v0.2.x. Only 0.11.0, the installer's latest.
- The ovnfs source. Nobody read it; it ran only inside the VM.
- the host itself, a container, macOS (NFS frontend) or Windows.
- A filesystem with reflinks (Btrfs, XFS). The VM was ext4.
- bun's cache on a different filesystem from the worktree, the layout lasso's
  dev containers use, where a worktree's install copies instead of
  hardlinking.
- A real coding agent working in a checkout. The agent was simulated with
  shell, python, bun, git and jj processes.
- `go build` or any compiler with an incremental cache in a checkout; Go was
  not installed. Hazard b covers Vite only.
- Power loss or a forced VM stop. The reboot was clean; `kill -9` of the
  daemon is the nearest case measured.
- Bind-mounting a checkout into a container or a second user namespace. Only
  the `Permission denied` for root and `nobody` was observed.
- Remote features (`attach`, `send`, `push`, `share`), snapshots and forks
  beyond the snapshot `apply` takes, submodules, Git LFS.
- More than 50 checkouts, or daemon memory over days.
- `OVNFS_MEMORY=0` under a write-heavy build; only 2,000 small-file creates
  and one `vite build` (21.4 s) ran with it.
