package main

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func tempRoot(t *testing.T) string {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return root
}

func mustWrite(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func save(root, message, name, content string) (string, error) {
	return saveInbox(root, message, name, strings.NewReader(content), int64(len(content)))
}

func TestInboxSavesUnderTheMessageFolder(t *testing.T) {
	root := tempRoot(t)
	path, err := save(root, "m_abc123", "report.pdf", "hello")
	if err != nil || path != ".lasso-chat/inbox/m_abc123/report.pdf" {
		t.Fatalf("got %q, %v", path, err)
	}
	if got, _ := os.ReadFile(filepath.Join(root, path)); string(got) != "hello" {
		t.Fatalf("content %q", got)
	}
	// A second file of the same name is kept beside the first, never over it.
	again, err := save(root, "m_abc123", "report.pdf", "second")
	if err != nil || again != ".lasso-chat/inbox/m_abc123/1-report.pdf" {
		t.Fatalf("got %q, %v", again, err)
	}
	if got, _ := os.ReadFile(filepath.Join(root, path)); string(got) != "hello" {
		t.Fatal("the first file was written over")
	}
}

func TestInboxNameCannotNameAnotherFolder(t *testing.T) {
	root := tempRoot(t)
	for name, kept := range map[string]string{
		"../../../etc/cron.d/evil": "evil",
		"/etc/passwd":              "passwd",
		`..\..\x.bat`:              "x.bat",
		"..":                       "file",
		".ssh":                     "ssh",
		"a/../../b":                "b",
		"nul\x00byte":              "nul_byte",
		"":                         "file",
	} {
		path, err := save(root, "m_1", name, "x")
		if err != nil {
			t.Fatalf("%q: %v", name, err)
		}
		if !strings.HasPrefix(path, ".lasso-chat/inbox/m_1/") || !strings.HasSuffix(path, kept) {
			t.Fatalf("%q was saved as %q", name, path)
		}
	}
	if len(localName(strings.Repeat("x", 500))) != 100 {
		t.Fatal("a long name was not cut")
	}
	// Nothing was written anywhere else under the root.
	top, _ := os.ReadDir(root)
	if len(top) != 1 || top[0].Name() != ".lasso-chat" {
		t.Fatalf("the root holds %v", top)
	}
}

func TestInboxRefusesWhatIsNotAMessageID(t *testing.T) {
	root := tempRoot(t)
	for _, id := range []string{"../outbox", "m_../../x", "..", "", "m_", "x_abc", "m_a/b", "m_a\x00"} {
		if _, err := save(root, id, "f.txt", "x"); err == nil {
			t.Fatalf("message id %q was accepted", id)
		}
	}
	if _, err := os.Stat(filepath.Join(root, ".lasso-chat")); err == nil {
		t.Fatal("a folder was made for a refused id")
	}
}

func TestInboxRefusesAFolderThatLeadsElsewhere(t *testing.T) {
	outside := tempRoot(t)
	// .lasso-chat/inbox is a link out.
	root := tempRoot(t)
	os.Mkdir(filepath.Join(root, ".lasso-chat"), 0o755)
	os.Symlink(outside, filepath.Join(root, ".lasso-chat", "inbox"))
	if _, err := save(root, "m_1", "f.txt", "x"); err == nil {
		t.Fatal("a linked inbox was written through")
	}
	// .lasso-chat itself is a link out.
	root = tempRoot(t)
	os.Symlink(outside, filepath.Join(root, ".lasso-chat"))
	if _, err := save(root, "m_2", "f.txt", "x"); err == nil {
		t.Fatal("a linked .lasso-chat was written through")
	}
	// The message's own folder is a link out.
	root = tempRoot(t)
	os.MkdirAll(filepath.Join(root, ".lasso-chat", "inbox"), 0o755)
	os.Symlink(outside, filepath.Join(root, ".lasso-chat", "inbox", "m_3"))
	if _, err := save(root, "m_3", "f.txt", "x"); err == nil {
		t.Fatal("a linked message folder was written through")
	}
	found := 0
	filepath.Walk(outside, func(_ string, info os.FileInfo, _ error) error {
		if info != nil && !info.IsDir() {
			found++
		}
		return nil
	})
	if found != 0 {
		t.Fatalf("%d files were written outside the bot's folder", found)
	}
}

func TestInboxDoesNotWriteThroughALinkLeftWhereAFileWouldGo(t *testing.T) {
	root, outside := tempRoot(t), tempRoot(t)
	victim := filepath.Join(outside, "victim.txt")
	mustWrite(t, victim, "untouched")
	dir := filepath.Join(root, ".lasso-chat", "inbox", "m_1")
	os.MkdirAll(dir, 0o755)
	os.Symlink(victim, filepath.Join(dir, "f.txt"))
	path, err := save(root, "m_1", "f.txt", "new")
	if err != nil || path != ".lasso-chat/inbox/m_1/1-f.txt" {
		t.Fatalf("got %q, %v", path, err)
	}
	if got, _ := os.ReadFile(victim); string(got) != "untouched" {
		t.Fatal("the link's target was written")
	}
}

func TestInboxRemovesAFileThatDidNotArriveWhole(t *testing.T) {
	root := tempRoot(t)
	if _, err := saveInbox(root, "m_1", "f.txt", strings.NewReader("short"), 100); err == nil {
		t.Fatal("a short file was kept")
	}
	left, _ := os.ReadDir(filepath.Join(root, ".lasso-chat", "inbox", "m_1"))
	if len(left) != 0 {
		t.Fatalf("left behind: %v", left)
	}
	// And never more than it was told to expect.
	path, err := saveInbox(root, "m_1", "g.txt", strings.NewReader("exactly-ten-and-more"), 10)
	if err == nil {
		got, _ := os.ReadFile(filepath.Join(root, path))
		if string(got) != "exactly-te" {
			t.Fatalf("wrote %q", got)
		}
	}
}

func outboxRoot(t *testing.T) (string, string) {
	root, outside := tempRoot(t), tempRoot(t)
	mustWrite(t, filepath.Join(root, ".lasso-chat", "outbox", "report.pdf"), "pdf")
	mustWrite(t, filepath.Join(root, ".lasso-chat", "outbox", "sub", "deep.txt"), "deep")
	mustWrite(t, filepath.Join(root, "secret.env"), "TOKEN=x")
	mustWrite(t, filepath.Join(outside, "theirs.txt"), "theirs")
	return root, outside
}

func TestOutboxNamesAFileHoweverItIsSpelled(t *testing.T) {
	root, _ := outboxRoot(t)
	want := filepath.Join(root, ".lasso-chat", "outbox", "report.pdf")
	for _, path := range []string{"report.pdf", ".lasso-chat/outbox/report.pdf", "./.lasso-chat/outbox/report.pdf", want, "sub/../report.pdf"} {
		f, size, err := outboxFile(root, path, 0)
		if err != nil {
			t.Fatalf("%q: %v", path, err)
		}
		if f.Name() != want || size != 3 {
			t.Fatalf("%q opened %q (%d bytes)", path, f.Name(), size)
		}
		f.Close()
	}
	if f, _, err := outboxFile(root, "sub/deep.txt", 0); err != nil {
		t.Fatal(err)
	} else {
		f.Close()
	}
}

func TestOutboxRefusesEverythingOutsideIt(t *testing.T) {
	root, outside := outboxRoot(t)
	os.Symlink(filepath.Join(root, "secret.env"), filepath.Join(root, ".lasso-chat", "outbox", "link.env"))
	os.Symlink(outside, filepath.Join(root, ".lasso-chat", "outbox", "linkdir"))
	for _, path := range []string{
		"../../secret.env",
		"../outbox/../../secret.env",
		"sub/../../../secret.env",
		filepath.Join(root, "secret.env"),
		filepath.Join(outside, "theirs.txt"),
		"/etc/passwd",
		"link.env",           // a link out of the outbox
		"linkdir/theirs.txt", // through a linked folder
		".lasso-chat/outbox/../../secret.env",
		"secret.env",
		"sub", // a folder is not a file
		"",
		"missing.pdf",
	} {
		if f, _, err := outboxFile(root, path, 0); err == nil {
			f.Close()
			t.Fatalf("%q was opened", path)
		} else if strings.Contains(err.Error(), "TOKEN") || strings.Contains(err.Error(), outside) {
			t.Fatalf("the refusal of %q says too much: %v", path, err)
		}
	}
	// Over the size the server will take: refused here, before a byte is sent.
	if f, _, err := outboxFile(root, "report.pdf", 2); err == nil {
		f.Close()
		t.Fatal("a file over the limit was opened")
	}
}

func TestOutboxMissingOrLinkedElsewhereAttachesNothing(t *testing.T) {
	root, outside := outboxRoot(t)
	os.RemoveAll(filepath.Join(root, ".lasso-chat"))
	if _, _, err := outboxFile(root, "report.pdf", 0); err == nil || !strings.Contains(err.Error(), "create it") {
		t.Fatalf("got %v", err)
	}
	os.Mkdir(filepath.Join(root, ".lasso-chat"), 0o755)
	os.Symlink(outside, filepath.Join(root, ".lasso-chat", "outbox"))
	if f, _, err := outboxFile(root, "theirs.txt", 0); err == nil {
		f.Close()
		t.Fatal("a linked outbox was read through")
	}
}

func env(t *testing.T) []string {
	t.Helper()
	return commandEnv(os.Getenv, "disk", "jess")
}

func TestCommandRunsUnderShInTheBotsFolder(t *testing.T) {
	dir := tempRoot(t)
	r := runCommand("pwd; echo to stderr >&2; echo done", dir, 10*time.Second, env(t))
	if r.ExitCode != 0 || r.TimedOut {
		t.Fatalf("%+v", r)
	}
	for _, want := range []string{dir + "\n", "to stderr\n", "done\n"} {
		if !strings.Contains(r.Output, want) {
			t.Fatalf("output %q lacks %q", r.Output, want)
		}
	}
	if r := runCommand("true", dir, 10*time.Second, env(t)); r.ExitCode != 0 || r.Output != "" {
		t.Fatalf("%+v", r)
	}
	if r := runCommand("echo broken; exit 3", dir, 10*time.Second, env(t)); r.ExitCode != 3 || r.Output != "broken\n" {
		t.Fatalf("%+v", r)
	}
	if r := runCommand("no-such-program-anywhere --flag", dir, 10*time.Second, env(t)); r.ExitCode != 127 {
		t.Fatalf("%+v", r)
	}
}

func TestCommandHasNoStdin(t *testing.T) {
	r := runCommand("cat; echo after; read line || echo nothing-to-read", tempRoot(t), 10*time.Second, env(t))
	if r.ExitCode != 0 || r.TimedOut || r.Output != "after\nnothing-to-read\n" || r.Ms > 3000 {
		t.Fatalf("%+v", r)
	}
}

func TestCommandGetsAMinimalEnvironment(t *testing.T) {
	// What the relay's own environment looks like on a bot's host.
	relays := map[string]string{
		"PATH":                    os.Getenv("PATH"),
		"HOME":                    "/home/bot",
		"LANG":                    "en_US.UTF-8",
		"TZ":                      "America/Los_Angeles",
		"LASSO_CHAT_TOKEN":        "pb_canary-token",
		"LASSO_CHAT_URL":          "http://127.0.0.1:8787",
		"CANARY_SECRET":           "canary-value",
		"ANTHROPIC_API_KEY":       "sk-canary",
		"CLAUDE_CODE_OAUTH_TOKEN": "canary-oauth",
		"SSH_AUTH_SOCK":           "/tmp/canary.sock",
	}
	r := runCommand("env", tempRoot(t), 10*time.Second, commandEnv(func(k string) string { return relays[k] }, "disk", "jess"))
	seen := map[string]string{}
	for _, line := range strings.Split(strings.TrimSpace(r.Output), "\n") {
		k, v, _ := strings.Cut(line, "=")
		seen[k] = v
	}
	// The shell adds a few of its own; nothing else is there.
	for _, own := range []string{"PWD", "OLDPWD", "SHLVL", "_"} {
		delete(seen, own)
	}
	want := map[string]string{
		"PATH": relays["PATH"], "HOME": "/home/bot", "LANG": "en_US.UTF-8", "TZ": "America/Los_Angeles",
		"LASSO_JOB": "disk", "LASSO_BOT": "jess",
	}
	if len(seen) != len(want) {
		t.Fatalf("the command saw %v", seen)
	}
	for k, v := range want {
		if seen[k] != v {
			t.Fatalf("%s=%q, want %q", k, seen[k], v)
		}
	}
	if strings.Contains(r.Output, "canary") {
		t.Fatal("something of the relay's reached the command")
	}

	// And from the process's real environment.
	t.Setenv("LASSO_CHAT_TOKEN", "pb_canary-token")
	t.Setenv("CANARY_SECRET", "canary-value")
	real := runCommand(`echo "token=${LASSO_CHAT_TOKEN:-unset} canary=${CANARY_SECRET:-unset}"; env`, tempRoot(t), 10*time.Second, env(t))
	if !strings.Contains(real.Output, "token=unset canary=unset") || strings.Contains(real.Output, "canary-") {
		t.Fatalf("output %q", real.Output)
	}
	bare := commandEnv(func(string) string { return "" }, "j", "b")
	if strings.Join(bare, " ") != "PATH="+defaultPath+" LASSO_JOB=j LASSO_BOT=b" {
		t.Fatalf("%v", bare)
	}
}

func alive(pid int) bool {
	// A zombie still answers signal 0; what matters is that nothing is running.
	if syscall.Kill(pid, 0) != nil {
		return false
	}
	stat, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return true
	}
	fields := strings.Fields(string(stat[strings.LastIndex(string(stat), ")")+1:]))
	return len(fields) > 0 && fields[0] != "Z"
}

func readPid(t *testing.T, path string) int {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	pid, _ := strconv.Atoi(strings.TrimSpace(string(raw)))
	if pid <= 1 {
		t.Fatalf("no pid in %s", path)
	}
	return pid
}

func TestCommandPastItsTimeoutIsKilledWithEverythingItStarted(t *testing.T) {
	dir := tempRoot(t)
	// A child that spawns a sleeper of its own, and one that ignores the polite signal.
	r := runCommand(`sleep 60 & echo $! > sleeper.pid
sh -c 'trap "" TERM; sleep 60' & echo $! > stubborn.pid
echo started; sleep 60; echo never`, dir, time.Second, env(t))
	if r.ExitCode != 124 || !r.TimedOut || r.Output != "started\n" {
		t.Fatalf("%+v", r)
	}
	if r.Ms < 1000 || r.Ms > 4000 {
		t.Fatalf("took %d ms", r.Ms)
	}
	time.Sleep(200 * time.Millisecond)
	for _, file := range []string{"sleeper.pid", "stubborn.pid"} {
		if pid := readPid(t, filepath.Join(dir, file)); alive(pid) {
			syscall.Kill(pid, syscall.SIGKILL)
			t.Fatalf("%s (%d) outlived the timeout", file, pid)
		}
	}
}

func TestCommandThatLeavesSomethingRunningDoesNotHoldTheRun(t *testing.T) {
	dir := tempRoot(t)
	r := runCommand("sleep 30 & echo $! > left.pid; echo checked", dir, 10*time.Second, env(t))
	if r.ExitCode != 0 || r.TimedOut || r.Output != "checked\n" || r.Ms > 2000 {
		t.Fatalf("%+v", r)
	}
	syscall.Kill(readPid(t, filepath.Join(dir, "left.pid")), syscall.SIGKILL)
}

func TestCommandOutputIsCutAtTheCap(t *testing.T) {
	r := runCommand(`head -c 300000 /dev/zero | tr '\0' x; echo; echo the-end`, tempRoot(t), 10*time.Second, env(t))
	if r.ExitCode != 0 {
		t.Fatalf("exit %d", r.ExitCode)
	}
	if !strings.HasPrefix(r.Output, "xxxx") || !strings.HasSuffix(r.Output, truncatedTag) || strings.Contains(r.Output, "the-end") {
		t.Fatalf("output of %d bytes ends %q", len(r.Output), r.Output[max(0, len(r.Output)-40):])
	}
	if len(r.Output) != outputCap+len(truncatedTag) {
		t.Fatalf("kept %d bytes", len(r.Output))
	}
	small := runCommand(`head -c 1000 /dev/zero | tr '\0' y`, tempRoot(t), 10*time.Second, env(t))
	if small.Output != strings.Repeat("y", 1000) {
		t.Fatalf("kept %d bytes", len(small.Output))
	}
	// Bytes that are not text are made text, not passed on broken.
	odd := runCommand(`printf 'ok\377\376 done'`, tempRoot(t), 10*time.Second, env(t))
	if odd.Output != "ok\uFFFD done" && odd.Output != "ok\uFFFD\uFFFD done" {
		t.Fatalf("output %q", odd.Output)
	}
}
