"""lasso-prune: remove a stale worktree only once restic provably holds it.

Each case is a fake HOME with real git worktrees, so the script's own git calls
run for real. herdr, incus and systemctl are stubs; the backup gate is off
(BACKUP_UNIT="") unless a test passes a systemctl stub for it.

The properties pinned here are the ones whose failure deletes work:
  * a tree with recent activity, or a live process inside it, is never touched;
  * nothing is removed unless the backup's last run succeeded after the cutoff;
  * one unremovable unit is reported and the run continues to the next, then
    exits non-zero (the 2026-09-21 run died on the first root-owned file);
  * herdr unreachable means the herdr root is skipped, not treated as idle;
  * the short closed-agent gate applies only when lasso.db says every agent on
    the worktree is closed;
  * a dev container is deleted only when its worktree is gone, or its agents
    are all closed with nothing running inside it;
  * a folder lasso-next names (a herdr-core terminal, a parked agent, a bot)
    or an incus instance mounts is busy, and lasso-next unreadable turns the
    closed-agent gate off and fails the run;
  * lasso-next's checkouts age out under the same rules, and ~/scratch is
    never scanned;
  * a checkout with uncommitted changes, commits on no remote, or (a whole
    repository) a stash is never removed, at any age, in any root.
"""

from __future__ import annotations

import json
import os
import sqlite3
import subprocess
import time
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / "lasso-prune.sh"

OLD = "30 days ago"


def git(repo: Path, *args: str) -> str:
    return subprocess.run(
        ["git", "-C", str(repo), *args], check=True, capture_output=True, text=True
    ).stdout.strip()


def age(path: Path, when: str = OLD) -> None:
    subprocess.run(["find", str(path), "-exec", "touch", "-h", "-d", when, "{}", "+"], check=True)


def herdr_stub(tmp: Path, panes: list[str] | None = None, ok: bool = True) -> Path:
    stub = tmp / "herdr"
    if not ok:
        stub.write_text("#!/bin/sh\nexit 1\n")
    else:
        pane_json = json.dumps({"result": {"panes": [{"cwd": p} for p in (panes or [])]}})
        ws_json = json.dumps({"result": {"workspaces": []}})
        stub.write_text(
            "#!/bin/sh\n"
            f"case \"$1\" in pane) echo '{pane_json}';; workspace) echo '{ws_json}';; *) exit 1;; esac\n"
        )
    stub.chmod(0o755)
    return stub


def systemctl_stub(tmp: Path, *, state: str = "inactive", result: str = "success",
                   status: int = 0, started: int | None = None) -> Path:
    started = int(time.time()) - 600 if started is None else started
    stub = tmp / "systemctl"
    stub.write_text(
        "#!/bin/sh\n"
        f"printf 'ActiveState={state}\\nResult={result}\\nExecMainStatus={status}\\n"
        f"ExecMainStartTimestamp=@{started}\\n'\n"
    )
    stub.chmod(0o755)
    return stub


@pytest.fixture()
def home(tmp_path: Path) -> Path:
    h = tmp_path / "home"
    main = h / "projects" / "app"
    main.mkdir(parents=True)
    git(main, "init", "-q", "-b", "main")
    # Everything starts pushed and clean: ignored build output only, and every
    # branch's commits on origin. A test that wants unsaved work makes it.
    (main / ".gitignore").write_text("node_modules/\n")
    git(main, "add", ".gitignore")
    git(main, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "init")
    origin = tmp_path / "origin.git"
    subprocess.run(["git", "init", "-q", "--bare", str(origin)], check=True)
    git(main, "remote", "add", "origin", str(origin))
    git(main, "push", "-q", "origin", "main")
    for name in ("stale", "fresh"):
        wt = h / ".lasso" / "worktrees" / "app" / name
        git(main, "worktree", "add", "-q", "-b", name, str(wt))
        (wt / "node_modules" / "dep").mkdir(parents=True)
        (wt / "node_modules" / "dep" / "big.js").write_text("x" * 1000)
    age(h / ".lasso" / "worktrees" / "app" / "stale")
    sc = h / ".lasso" / "scratch" / "old-scratch"
    sc.mkdir(parents=True)
    (sc / "notes.md").write_text("n\n")
    age(sc)
    (h / ".herdr" / "worktrees").mkdir(parents=True)
    return h


@pytest.fixture(autouse=True)
def no_sudo(tmp_path: Path) -> None:
    # Never let a test reach real sudo: a stub that always refuses sits first
    # on PATH for the test that needs it.
    d = tmp_path / "nosudo"
    d.mkdir()
    (d / "sudo").write_text("#!/bin/sh\nexit 1\n")
    (d / "sudo").chmod(0o755)


def run(home: Path, tmp: Path, *, herdr: Path | None = None, **env: str) -> subprocess.CompletedProcess:
    e = {
        "PATH": f"{tmp / 'nosudo'}:{os.environ['PATH']}",
        "HOME": str(home),
        "HERDR_BIN": str(herdr or herdr_stub(tmp)),
        # Never the real incus or the real backup unit: on titan the first
        # would list, and could delete, live containers, and the second would
        # make every test depend on the last hourly backup.
        "INCUS_BIN": "",
        "BACKUP_UNIT": "",
        # No lasso-next unless a test makes one: never the real hc.
        "HC_BIN": str(tmp / "no-hc"),
        **env,
    }
    return subprocess.run(["bash", str(SCRIPT)], env=e, capture_output=True, text=True, cwd=tmp)


def test_stale_worktree_is_removed_and_logged(home: Path, tmp_path: Path) -> None:
    r = run(home, tmp_path)
    assert r.returncode == 0, r.stdout + r.stderr
    stale = home / ".lasso" / "worktrees" / "app" / "stale"
    fresh = home / ".lasso" / "worktrees" / "app" / "fresh"
    assert not stale.exists()
    assert fresh.exists(), "a worktree with recent activity must be kept"
    assert not (home / ".lasso" / "scratch" / "old-scratch").exists()
    line = next(ln for ln in r.stdout.splitlines() if ln.startswith(f"lasso-prune: removed {stale}"))
    assert "stale dirty=0 unpushed=0" in line, line
    listed = git(home / "projects" / "app", "worktree", "list")
    assert "worktrees/app/stale" not in listed and "worktrees/app/fresh" in listed


def test_dry_run_changes_nothing(home: Path, tmp_path: Path) -> None:
    r = run(home, tmp_path, DRY_RUN="1")
    assert r.returncode == 0, r.stderr
    assert "would remove" in r.stdout and "app/stale" in r.stdout
    assert (home / ".lasso" / "worktrees" / "app" / "stale").exists()


def test_process_inside_keeps_the_unit(home: Path, tmp_path: Path) -> None:
    stale = home / ".lasso" / "worktrees" / "app" / "stale"
    proc = subprocess.Popen(["sleep", "60"], cwd=stale)
    try:
        r = run(home, tmp_path)
    finally:
        proc.kill()
    assert r.returncode == 0, r.stderr
    assert stale.exists()
    assert "busy, kept" in r.stdout


def test_herdr_pane_keeps_the_unit(home: Path, tmp_path: Path) -> None:
    stale = home / ".lasso" / "worktrees" / "app" / "stale"
    r = run(home, tmp_path, herdr=herdr_stub(tmp_path, panes=[str(stale / "sub")]))
    assert r.returncode == 0, r.stderr
    assert stale.exists()


def test_unremovable_unit_is_reported_and_the_run_continues(home: Path, tmp_path: Path) -> None:
    stale = home / ".lasso" / "worktrees" / "app" / "stale"
    locked = stale / "node_modules" / "locked"  # ignored, so not unsaved work
    locked.mkdir()
    (locked / "f").write_text("f")
    age(stale)
    locked.chmod(0o555)  # stands in for a root-owned __pycache__
    try:
        r = run(home, tmp_path)
    finally:
        locked.chmod(0o755)
    assert r.returncode == 1
    assert "FAILED" in r.stderr and str(stale) in r.stderr
    assert not (home / ".lasso" / "scratch" / "old-scratch").exists(), "the next unit still ran"


def test_herdr_unreachable_skips_herdr_root_and_fails(home: Path, tmp_path: Path) -> None:
    hw = home / ".herdr" / "worktrees" / "app" / "h1"
    hw.mkdir(parents=True)
    (hw / "f").write_text("f")
    age(hw)
    r = run(home, tmp_path, herdr=herdr_stub(tmp_path, ok=False))
    assert r.returncode == 1
    assert hw.exists()
    assert not (home / ".lasso" / "worktrees" / "app" / "stale").exists()


# --- the backup gate ---------------------------------------------------------

def test_recent_successful_backup_lets_removal_through(home: Path, tmp_path: Path) -> None:
    r = run(home, tmp_path, BACKUP_UNIT="b.service", SYSTEMCTL_BIN=str(systemctl_stub(tmp_path)))
    assert r.returncode == 0, r.stdout + r.stderr
    assert not (home / ".lasso" / "worktrees" / "app" / "stale").exists()


@pytest.mark.parametrize("stub_args, why", [
    ({"result": "exit-code", "status": 1}, "result=exit-code"),
    ({"started": int(time.time()) - 3 * 86400}, "has not run since"),
    ({"state": "activating"}, "still activating"),
])
def test_unproven_backup_holds_every_unit(home: Path, tmp_path: Path, stub_args: dict, why: str) -> None:
    stub = systemctl_stub(tmp_path, **stub_args)
    r = run(home, tmp_path, BACKUP_UNIT="b.service", SYSTEMCTL_BIN=str(stub), BACKUP_WAIT_SECS="0")
    assert r.returncode == 1, r.stdout + r.stderr
    assert (home / ".lasso" / "worktrees" / "app" / "stale").exists()
    assert (home / ".lasso" / "scratch" / "old-scratch").exists()
    assert "held, backup unproven" in r.stdout
    assert why in r.stderr


# --- the closed-agent gate ---------------------------------------------------

def lasso_db(home: Path, rows: list[tuple[str, str]]) -> None:
    """rows: (work_dir, closed_at) -- closed_at '' means the agent is open."""
    db = sqlite3.connect(home / ".lasso" / "lasso.db")
    db.execute("create table agents (id text primary key, work_dir text not null default '',"
               " closed_at text not null default '')")
    db.executemany("insert into agents values (?, ?, ?)",
                   [(str(i), wd, c) for i, (wd, c) in enumerate(rows)])
    db.commit()
    db.close()


def test_closed_agent_worktree_ages_out_after_closed_gate(home: Path, tmp_path: Path) -> None:
    wts = home / ".lasso" / "worktrees" / "app"
    main = home / "projects" / "app"
    for name in ("closed", "open", "unknown"):
        git(main, "worktree", "add", "-q", "-b", name, str(wts / name))
        (wts / name / "node_modules").mkdir()
        (wts / name / "node_modules" / "wip.js").write_text("ignored\n")
        age(wts / name, "2 days ago")
    lasso_db(home, [(str(wts / "closed"), "2026-09-01T00:00:00Z"),
                    (str(wts / "open"), "2026-09-01T00:00:00Z"),  # an older, closed agent ...
                    (str(wts / "open"), "")])                      # ... and a live one
    r = run(home, tmp_path)
    assert r.returncode == 0, r.stdout + r.stderr
    assert not (wts / "closed").exists(), "every agent closed and 2d idle: past the 1d gate"
    assert (wts / "open").exists(), "any open agent keeps the full 14d"
    assert (wts / "unknown").exists(), "no agent record keeps the full 14d"


def test_unreadable_lasso_db_falls_back_to_full_age(home: Path, tmp_path: Path) -> None:
    wt = home / ".lasso" / "worktrees" / "app" / "fresh"
    age(wt, "2 days ago")
    (home / ".lasso" / "lasso.db").write_text("not a database")
    r = run(home, tmp_path)
    assert r.returncode == 0, r.stdout + r.stderr
    assert wt.exists()


# --- dev containers ----------------------------------------------------------

def incus_stub(tmp: Path, instances: list[dict]) -> tuple[Path, Path]:
    calls = tmp / "incus-calls"
    listing = tmp / "incus-list.json"
    listing.write_text(json.dumps(instances))
    stub = tmp / "incus"
    stub.write_text(
        "#!/bin/sh\n"
        f"echo \"$*\" >> '{calls}'\n"
        f"case \"$1\" in list) cat '{listing}';; delete) exit 0;; *) exit 1;; esac\n"
    )
    stub.chmod(0o755)
    return stub, calls


def test_dev_container_is_deleted_only_when_its_worktree_is_gone(home: Path, tmp_path: Path) -> None:
    live = home / ".lasso" / "worktrees" / "app" / "fresh"
    gone = home / ".lasso" / "worktrees" / "app" / "long-gone"
    stub, calls = incus_stub(tmp_path, [
        {"project": "default", "name": "dev-gone", "config": {"user.lasso.worktree": str(gone)}},
        {"project": "default", "name": "dev-live", "config": {"user.lasso.worktree": str(live)}},
        {"project": "lasso", "name": "relative", "config": {"user.lasso.worktree": "wt/x"}},
        {"project": "titan-norm-ct", "name": "norm", "config": {}},
    ])
    r = run(home, tmp_path, INCUS_BIN=str(stub))
    assert r.returncode == 0, r.stdout + r.stderr
    deletes = [c for c in calls.read_text().splitlines() if c.startswith("delete")]
    assert deletes == ["delete --force --project default dev-gone"]
    assert "deleted 1 dev container(s)" in r.stdout


def test_dev_container_sweep_dry_run_deletes_nothing(home: Path, tmp_path: Path) -> None:
    stub, calls = incus_stub(tmp_path, [
        {"project": "default", "name": "dev-gone",
         "config": {"user.lasso.worktree": str(tmp_path / "nowhere")}},
    ])
    r = run(home, tmp_path, INCUS_BIN=str(stub), DRY_RUN="1")
    assert r.returncode == 0, r.stdout + r.stderr
    assert "would delete dev container default/dev-gone" in r.stdout
    assert not any(c.startswith("delete") for c in calls.read_text().splitlines())


def test_dev_container_of_closed_agent_goes_even_while_worktree_stays(home: Path, tmp_path: Path) -> None:
    wts = home / ".lasso" / "worktrees" / "app"
    fresh, busy = wts / "fresh", wts / "stale"
    lasso_db(home, [(str(fresh), "2026-09-01T00:00:00Z"), (str(busy), "2026-09-01T00:00:00Z")])
    stub, calls = incus_stub(tmp_path, [
        {"project": "default", "name": "dev-closed", "config": {"user.lasso.worktree": str(fresh)}},
        {"project": "default", "name": "dev-busy", "config": {"user.lasso.worktree": str(busy)}},
    ])
    proc = subprocess.Popen(["sleep", "60"], cwd=busy)
    try:
        r = run(home, tmp_path, INCUS_BIN=str(stub))
    finally:
        proc.kill()
    assert r.returncode == 0, r.stdout + r.stderr
    assert fresh.exists(), "the worktree itself is recent and keeps its own gate"
    deletes = [c for c in calls.read_text().splitlines() if c.startswith("delete")]
    assert deletes == ["delete --force --project default dev-closed"]


# --- lasso-next ----------------------------------------------------------------

def hc_stub(tmp: Path, cwds: list[str] | None = None, ok: bool = True) -> Path:
    stub = tmp / "hc"
    if not ok:
        stub.write_text("#!/bin/sh\nexit 1\n")
    else:
        terms = [{"address": f"t{i}", "cwd": c, "state": "finished"} for i, c in enumerate(cwds or [])]
        terms.append({"address": "box/t1", "cwd": "/elsewhere", "state": "live"})
        stub.write_text(f"#!/bin/sh\necho '{json.dumps({'terminals': terms})}'\n")
    stub.chmod(0o755)
    return stub


def next_db(home: Path, parked: list[tuple[str, dict]] = (), bots: list[str] = ()) -> Path:
    path = home / ".lasso" / "next" / "lasso.db"
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    db.execute("create table parked (id integer primary key, title text not null, cwd text not null,"
               " machine text, labels text not null, summary text, parked_ms integer not null)")
    db.execute("create table bots (name text primary key, folder text not null, machine text)")
    db.executemany("insert into parked (title, cwd, labels, parked_ms) values ('t', ?, ?, 0)",
                   [(cwd, json.dumps(labels)) for cwd, labels in parked])
    db.executemany("insert into bots values (?, ?, null)", [(f"b{i}", f) for i, f in enumerate(bots)])
    db.commit()
    db.close()
    return path


@pytest.fixture()
def next_home(home: Path) -> Path:
    main = home / "projects" / "app"
    for name in ("parked", "termed", "idle"):
        co = home / ".lasso" / "checkouts" / "app" / name
        git(main, "worktree", "add", "-q", "-b", f"co-{name}", str(co))
        age(co)
    (home / "scratch" / "old").mkdir(parents=True)
    (home / "scratch" / "old" / "f").write_text("f")
    age(home / "scratch" / "old")
    return home


def test_lasso_next_folders_are_busy_and_its_roots_age_out(next_home: Path, tmp_path: Path) -> None:
    home = next_home
    cos = home / ".lasso" / "checkouts" / "app"
    next_db(home, parked=[(str(home), {"lasso.checkout": str(cos / "parked")})])
    hc = hc_stub(tmp_path, [str(cos / "termed" / "sub")])
    r = run(home, tmp_path, HC_BIN=str(hc))
    assert r.returncode == 0, r.stdout + r.stderr
    assert (cos / "parked").exists(), "a parked agent's checkout is busy"
    assert (cos / "termed").exists(), "a herdr-core terminal's folder is busy, finished or not"
    assert not (cos / "idle").exists(), "an old checkout nothing names ages out"
    assert (home / "scratch" / "old").exists(), "~/scratch is never scanned"


def test_lasso_next_terminal_keeps_a_closed_lasso_worktree(home: Path, tmp_path: Path) -> None:
    wts = home / ".lasso" / "worktrees" / "app"
    git(home / "projects" / "app", "worktree", "add", "-q", "-b", "resumed", str(wts / "resumed"))
    age(wts / "resumed", "2 days ago")
    lasso_db(home, [(str(wts / "resumed"), "2026-09-01T00:00:00Z")])
    next_db(home)
    r = run(home, tmp_path, HC_BIN=str(hc_stub(tmp_path, [str(wts / "resumed")])))
    assert r.returncode == 0, r.stdout + r.stderr
    assert (wts / "resumed").exists(), "resumed by lasso-next: busy despite a closed lasso record"


@pytest.mark.parametrize("broken", ["db", "hc"])
def test_unreadable_lasso_next_turns_the_closed_gate_off(home: Path, tmp_path: Path, broken: str) -> None:
    wts = home / ".lasso" / "worktrees" / "app"
    git(home / "projects" / "app", "worktree", "add", "-q", "-b", "closed", str(wts / "closed"))
    age(wts / "closed", "2 days ago")
    lasso_db(home, [(str(wts / "closed"), "2026-09-01T00:00:00Z")])
    if broken == "db":
        path = home / ".lasso" / "next" / "lasso.db"
        path.parent.mkdir(parents=True)
        path.write_text("not a database")
        hc = hc_stub(tmp_path)
    else:
        next_db(home)
        hc = hc_stub(tmp_path, ok=False)
    r = run(home, tmp_path, HC_BIN=str(hc))
    assert r.returncode == 1, r.stdout + r.stderr
    assert (wts / "closed").exists(), "no fast gate while lasso-next cannot be read"
    assert "closed-agent gate is off" in r.stderr
    assert not (wts / "stale").exists(), "the full-age gate still applies"


def test_incus_mount_keeps_the_folder(next_home: Path, tmp_path: Path) -> None:
    home = next_home
    mounted = home / ".lasso" / "checkouts" / "app" / "parked"
    stub, calls = incus_stub(tmp_path, [
        {"project": "default", "name": "svc", "config": {},
         "expanded_devices": {"data": {"type": "disk", "source": str(mounted / "data"), "path": "/data"}}},
    ])
    r = run(home, tmp_path, INCUS_BIN=str(stub))
    assert r.returncode == 0, r.stdout + r.stderr
    assert mounted.exists(), "an instance's bind mount is busy"
    assert not (home / ".lasso" / "checkouts" / "app" / "idle").exists()


def test_incus_unreadable_skips_lasso_next_roots(next_home: Path, tmp_path: Path) -> None:
    home = next_home
    stub = tmp_path / "incus"
    stub.write_text("#!/bin/sh\nexit 1\n")
    stub.chmod(0o755)
    r = run(home, tmp_path, INCUS_BIN=str(stub))
    assert r.returncode == 1
    assert (home / ".lasso" / "checkouts" / "app" / "idle").exists()


# --- unsaved git work ------------------------------------------------------------

def commit(repo: Path, name: str) -> None:
    (repo / name).write_text(name)
    git(repo, "add", name)
    git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", name)


@pytest.mark.parametrize("root", [".lasso/worktrees", ".lasso/checkouts", ".herdr/worktrees"])
@pytest.mark.parametrize("state", ["uncommitted", "untracked", "unpushed-no-upstream", "ahead-of-upstream"])
def test_unsaved_git_work_is_never_removed(home: Path, tmp_path: Path, root: str, state: str) -> None:
    main = home / "projects" / "app"
    wt = home / root / "app" / f"w-{state}"
    git(main, "worktree", "add", "-q", "-b", f"w-{state}", str(wt))
    if state == "uncommitted":
        (wt / ".gitignore").write_text("changed\n")
    elif state == "untracked":
        (wt / "new.txt").write_text("n")
    elif state == "unpushed-no-upstream":
        commit(wt, "local.txt")
    else:
        git(wt, "push", "-q", "-u", "origin", f"w-{state}")
        commit(wt, "ahead.txt")
    age(wt)
    r = run(home, tmp_path)
    assert wt.exists(), r.stdout
    assert f"kept, unsaved git work: {wt}" in r.stdout
    assert not (home / ".lasso" / "worktrees" / "app" / "stale").exists(), "clean and pushed still goes"


def test_pushed_branch_with_upstream_is_removed(home: Path, tmp_path: Path) -> None:
    main = home / "projects" / "app"
    wt = home / ".lasso" / "checkouts" / "app" / "pushed"
    git(main, "worktree", "add", "-q", "-b", "pushed", str(wt))
    commit(wt, "done.txt")
    git(wt, "push", "-q", "-u", "origin", "pushed")
    age(wt)
    r = run(home, tmp_path)
    assert r.returncode == 0, r.stdout + r.stderr
    assert not wt.exists()


@pytest.mark.parametrize("state", ["stash", "other-branch", "no-remote"])
def test_whole_repository_in_a_unit_checks_every_branch_and_stash(
        home: Path, tmp_path: Path, state: str) -> None:
    sc = home / ".lasso" / "scratch" / f"repo-{state}"
    sc.mkdir(parents=True)
    git(sc, "init", "-q", "-b", "main")
    commit(sc, "a.txt")
    if state != "no-remote":
        origin = tmp_path / f"o-{state}.git"
        subprocess.run(["git", "init", "-q", "--bare", str(origin)], check=True)
        git(sc, "remote", "add", "origin", str(origin))
        git(sc, "push", "-q", "-u", "origin", "main")
    if state == "stash":
        (sc / "a.txt").write_text("changed")
        git(sc, "-c", "user.email=t@t", "-c", "user.name=t", "stash", "-q")
    elif state == "other-branch":
        git(sc, "checkout", "-q", "-b", "side")
        commit(sc, "side.txt")
        git(sc, "checkout", "-q", "main")
    age(sc)
    r = run(home, tmp_path)
    assert sc.exists(), r.stdout
    assert "kept, unsaved git work" in r.stdout
