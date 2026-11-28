package main

// The three things the server may ask to have done where the bot lives, and
// nothing else: run a watch's command, save an incoming file under
// .lasso-chat/inbox/<message_id>/, and read an outgoing one from .lasso-chat/outbox/.
// Each is confined here, whatever the server sends.

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	outputCap    = 64 * 1024
	truncatedTag = "\n[output cut off at 64 KiB]"
	// What a command inherits when the relay itself has no PATH.
	defaultPath = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
	// How long a polite signal is given before the group is killed outright.
	killGrace = time.Second
	// How long after the shell exits its output is still read: a child it left
	// running with the pipe open does not hold the run.
	drainGrace = 150 * time.Millisecond
)

// errConfined is every refusal of a path: it says what was wrong in words the
// bot may read, and never echoes more of the path than its last segment.
type errConfined struct{ msg string }

func (e errConfined) Error() string { return e.msg }

var (
	messageID = regexp.MustCompile(`^m_[A-Za-z0-9_-]{1,64}$`)
	unsafe    = regexp.MustCompile(`[^A-Za-z0-9._-]+`)
)

// localName is a file name with nothing in it that could name another folder.
func localName(raw string) string {
	last := raw
	if i := strings.LastIndexAny(last, `/\`); i >= 0 {
		last = last[i+1:]
	}
	name := strings.TrimLeft(unsafe.ReplaceAllString(last, "_"), "._")
	if len(name) > 100 {
		name = name[:100]
	}
	if name == "" {
		return "file"
	}
	return name
}

// inboxFile makes and opens a new file for one incoming attachment under
// root/.lasso-chat/inbox/<messageID>/ and returns it with its path relative to
// root. It never overwrites, and refuses a message id that is not one and a
// folder that, once every symlink is resolved, is not where it should be.
func inboxFile(root, message, name string) (*os.File, string, error) {
	if !messageID.MatchString(message) {
		return nil, "", errConfined{"that message id is not one a folder is made for"}
	}
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return nil, "", errConfined{"the bot's folder could not be read"}
	}
	dir := filepath.Join(realRoot, ".lasso-chat", "inbox", message)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, "", errConfined{"the inbox folder could not be made"}
	}
	// Where the folder really is: a link anywhere along the way must not lead out.
	realDir, err := filepath.EvalSymlinks(dir)
	if err != nil || realDir != dir {
		return nil, "", errConfined{".lasso-chat/inbox does not lead where it should"}
	}
	clean := localName(name)
	for i := 0; i < 1000; i++ {
		candidate := clean
		if i > 0 {
			candidate = fmt.Sprintf("%d-%s", i, clean)
		}
		target := filepath.Join(realDir, candidate)
		if filepath.Dir(target) != realDir {
			return nil, "", errConfined{"that name leaves the inbox"}
		}
		// O_EXCL: a new file only, never through a link someone left there.
		f, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if err == nil {
			rel, _ := filepath.Rel(realRoot, target)
			return f, filepath.ToSlash(rel), nil
		}
		if !errors.Is(err, os.ErrExist) {
			return nil, "", errConfined{"the file could not be made"}
		}
	}
	return nil, "", errConfined{"too many files of that name"}
}

// saveInbox writes one incoming attachment, at most size bytes of it, and
// returns its path relative to root. A file that does not arrive whole is removed.
func saveInbox(root, message, name string, body io.Reader, size int64) (string, error) {
	f, rel, err := inboxFile(root, message, name)
	if err != nil {
		return "", err
	}
	n, err := io.Copy(f, io.LimitReader(body, size))
	closeErr := f.Close()
	if err != nil || closeErr != nil || n != size {
		os.Remove(f.Name())
		return "", errConfined{"the file did not arrive whole"}
	}
	return rel, nil
}

// outboxFile opens a file the bot wants to attach. Once every symlink is
// resolved it must be a regular file inside root/.lasso-chat/outbox/; "report.pdf",
// ".lasso-chat/outbox/report.pdf" and the absolute path all name the same file.
func outboxFile(root, path string, maxBytes int64) (*os.File, int64, error) {
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return nil, 0, errConfined{"the bot's folder could not be read"}
	}
	base := filepath.Join(realRoot, ".lasso-chat", "outbox")
	realBase, err := filepath.EvalSymlinks(base)
	if err != nil {
		return nil, 0, errConfined{"there is no .lasso-chat/outbox/ folder: create it and put the file there first"}
	}
	if realBase != base {
		return nil, 0, errConfined{".lasso-chat/outbox does not lead where it should"}
	}
	if path == "" {
		return nil, 0, errConfined{"no file was named"}
	}
	candidate := filepath.Join(base, path)
	switch {
	case filepath.IsAbs(path):
		candidate = filepath.Clean(path)
	case strings.HasPrefix(path, ".lasso-chat/outbox/"), strings.HasPrefix(path, "./.lasso-chat/outbox/"):
		candidate = filepath.Join(realRoot, path)
	}
	real, err := filepath.EvalSymlinks(candidate)
	if err != nil {
		return nil, 0, errConfined{"no such file in .lasso-chat/outbox/: " + localName(path)}
	}
	if !strings.HasPrefix(real, base+string(filepath.Separator)) {
		return nil, 0, errConfined{"only files inside .lasso-chat/outbox/ can be attached"}
	}
	f, err := os.Open(real)
	if err != nil {
		return nil, 0, errConfined{"that file could not be read"}
	}
	// What was opened is what is checked: a regular file, of a size worth sending.
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		f.Close()
		return nil, 0, errConfined{"that is not a file"}
	}
	if maxBytes > 0 && info.Size() > maxBytes {
		f.Close()
		return nil, 0, errConfined{"that file is over the size limit"}
	}
	return f, info.Size(), nil
}

// commandEnv is what a watch's command is given, and nothing more: PATH, HOME,
// LANG and TZ as the relay has them, and the names of the job and the bot.
// Nothing else the relay holds reaches it: not the bot's token, not the
// server's address.
func commandEnv(lookup func(string) string, job, bot string) []string {
	path := lookup("PATH")
	if path == "" {
		path = defaultPath
	}
	env := []string{"PATH=" + path}
	for _, key := range []string{"HOME", "LANG", "TZ"} {
		if v := lookup(key); v != "" {
			env = append(env, key+"="+v)
		}
	}
	return append(env, "LASSO_JOB="+job, "LASSO_BOT="+bot)
}

type runResult struct {
	ExitCode int    `json:"exit_code"`
	TimedOut bool   `json:"timed_out"`
	Output   string `json:"output"`
	Ms       int64  `json:"ms"`
}

// capped keeps the first outputCap bytes written to it and notes that there
// were more.
type capped struct {
	mu        sync.Mutex
	buf       bytes.Buffer
	truncated bool
}

func (c *capped) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	room := outputCap - c.buf.Len()
	if len(p) > room {
		c.truncated = true
		if room > 0 {
			c.buf.Write(p[:room])
		}
		return len(p), nil
	}
	return c.buf.Write(p)
}

func (c *capped) String() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := strings.ToValidUTF8(c.buf.String(), "�")
	if c.truncated {
		out += truncatedTag
	}
	return out
}

// runCommand runs one watch command to its end or to its timeout: sh -c in
// dir, stdin closed, the minimal environment, its own process group (killed
// as a group at the timeout, politely and then not), stdout and stderr
// together up to the cap. It never returns an error: what went wrong is the
// result.
func runCommand(command, dir string, timeout time.Duration, env []string) runResult {
	started := time.Now()
	done := func(code int, timedOut bool, out string) runResult {
		return runResult{ExitCode: code, TimedOut: timedOut, Output: out, Ms: time.Since(started).Milliseconds()}
	}
	read, write, err := os.Pipe()
	if err != nil {
		return done(127, false, "the command could not be started\n")
	}
	cmd := exec.Command("sh", "-c", command)
	cmd.Dir = dir
	cmd.Env = env
	// No stdin: a command that waits to be typed at reads end-of-file.
	cmd.Stdin = nil
	cmd.Stdout = write
	cmd.Stderr = write
	// Its own process group, so a timeout takes its children too.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		read.Close()
		write.Close()
		return done(127, false, "the command could not be started\n")
	}
	write.Close()
	var out capped
	drained := make(chan struct{})
	go func() {
		io.Copy(&out, read)
		close(drained)
	}()
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()

	pgid := cmd.Process.Pid
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case err := <-exited:
		// The shell is done. Give what it printed a moment to arrive.
		select {
		case <-drained:
		case <-time.After(drainGrace):
		}
		read.Close()
		code := 0
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			code = exit.ExitCode()
			if code < 0 {
				code = 128
			}
		} else if err != nil {
			code = 1
		}
		return done(code, false, out.String())
	case <-timer.C:
		syscall.Kill(-pgid, syscall.SIGTERM)
		select {
		case <-exited:
		case <-time.After(killGrace):
		}
		// What ignores the polite signal is not asked twice, and neither is
		// anything the shell started.
		syscall.Kill(-pgid, syscall.SIGKILL)
		select {
		case <-drained:
		case <-time.After(drainGrace):
		}
		read.Close()
		return done(124, true, out.String())
	}
}
