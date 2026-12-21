package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// lines collects what the relay writes to its stdout.
type lines struct {
	mu  sync.Mutex
	got []string
}

func (l *lines) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.got = append(l.got, strings.TrimRight(string(p), "\n"))
	return len(p), nil
}

func (l *lines) all() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.got...)
}

func until(t *testing.T, what string, check func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !check() {
		if time.Now().After(deadline) {
			t.Fatalf("%s did not happen in time", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func testRelay(url, dir string, out io.Writer) *relay {
	return newRelay(config{
		url: url, token: "pb_test-token", dir: dir, session: "test-session-1",
		backoffMin: 5 * time.Millisecond, backoffMax: 40 * time.Millisecond,
	}, out)
}

func sse(w http.ResponseWriter, id, event, data string) {
	if id != "" {
		fmt.Fprintf(w, "id: %s\n", id)
	}
	fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, data)
	w.(http.Flusher).Flush()
}

func message(text string, eventID int) string {
	return fmt.Sprintf(`{"rpc":{"jsonrpc":"2.0","method":"notifications/claude/channel","params":{"content":%q}},"event_id":%d}`, text, eventID)
}

// A stream that drops, comes back, repeats a frame, and then comes back as
// another server process: every message reaches stdout once, in order, and
// every one is acknowledged.
func TestStreamResumesWithoutLossOrRepeat(t *testing.T) {
	var mu sync.Mutex
	var log []string
	connections := 0
	ackFailures := 1
	note := func(s string) { mu.Lock(); log = append(log, s); mu.Unlock() }

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Header.Get("Authorization") != "Bearer pb_test-token" ||
			req.Header.Get("Lasso-Chat-Relay-Protocol") != protocol ||
			req.Header.Get("Lasso-Chat-Relay-Session") != "test-session-1" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch req.URL.Path {
		case "/relay/v1/ack":
			var a struct {
				ID      string `json:"id"`
				EventID int    `json:"event_id"`
			}
			json.NewDecoder(req.Body).Decode(&a)
			mu.Lock()
			// The ack of the second frame is lost once: the connection is about to drop.
			fail := a.ID == "e1:2" && ackFailures > 0
			if fail {
				ackFailures--
			}
			mu.Unlock()
			if fail {
				w.WriteHeader(http.StatusBadGateway)
				return
			}
			note(fmt.Sprintf("ack %s event=%d", a.ID, a.EventID))
			w.Write([]byte(`{"ok":true}`))
		case "/relay/v1/stream":
			mu.Lock()
			connections++
			n := connections
			mu.Unlock()
			note(fmt.Sprintf("stream %d last=%q", n, req.Header.Get("Last-Event-ID")))
			w.Header().Set("Content-Type", "text/event-stream")
			switch n {
			case 1:
				sse(w, "", "hello", `{"epoch":"e1"}`)
				sse(w, "e1:1", "message", message("A", 11))
				sse(w, "e1:2", "message", message("B", 12))
				// The connection drops.
			case 2:
				sse(w, "", "hello", `{"epoch":"e1"}`)
				// The server did not know the relay had the second frame, and sends it again.
				sse(w, "e1:2", "message", message("B", 12))
				sse(w, "e1:3", "message", message("C", 13))
			case 3:
				// A new server process: its numbering starts over at 1.
				sse(w, "", "hello", `{"epoch":"e2"}`)
				sse(w, "e2:1", "message", message("D", 14))
				<-req.Context().Done()
			default:
				<-req.Context().Done()
			}
		}
	}))
	defer server.Close()

	var out lines
	r := testRelay(server.URL, t.TempDir(), &out)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go r.stream(ctx)

	until(t, "four messages", func() bool { return len(out.all()) >= 4 })
	time.Sleep(60 * time.Millisecond)
	var contents []string
	for _, line := range out.all() {
		var m struct {
			Method string `json:"method"`
			Params struct {
				Content string `json:"content"`
			} `json:"params"`
		}
		if json.Unmarshal([]byte(line), &m) != nil || m.Method != "notifications/claude/channel" {
			t.Fatalf("stdout line %q is not the message as the server sent it", line)
		}
		contents = append(contents, m.Params.Content)
	}
	if got := strings.Join(contents, ""); got != "ABCD" {
		t.Fatalf("stdout got %q, want each of A B C D once and in order", got)
	}

	mu.Lock()
	defer mu.Unlock()
	joined := strings.Join(log, "\n")
	for _, want := range []string{
		`stream 1 last=""`,
		"ack e1:1 event=11",
		// The cursor says how far it got, so nothing before it is sent again…
		`stream 2 last="e1:2"`,
		"ack e1:3 event=13",
		`stream 3 last="e1:3"`,
		"ack e2:1 event=14",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("the server did not see %q:\n%s", want, joined)
		}
	}
	// …and the ack that was lost is sent before the stream is opened again.
	ack, second := strings.Index(joined, "ack e1:2 event=12"), strings.Index(joined, "stream 2")
	if ack < 0 || second < 0 || ack > second {
		t.Fatalf("the lost ack was not flushed before the reconnect:\n%s", joined)
	}
	if strings.Count(joined, "ack e1:2 event=12") != 1 {
		t.Fatalf("the repeated frame was acknowledged as if new:\n%s", joined)
	}
}

func TestStreamBacksOffAndStopsWhenToldItIsTooOld(t *testing.T) {
	var mu sync.Mutex
	var at []time.Time
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		mu.Lock()
		at = append(at, time.Now())
		n := len(at)
		mu.Unlock()
		if n <= 4 {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		sse(w, "", "closed", `{"reason":"too_old","message":"update"}`)
	}))
	defer server.Close()
	r := testRelay(server.URL, t.TempDir(), io.Discard)
	done := make(chan struct{})
	go func() { r.stream(context.Background()); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the relay kept asking a server that cannot speak to it")
	}
	mu.Lock()
	defer mu.Unlock()
	if len(at) != 5 {
		t.Fatalf("%d connections", len(at))
	}
	// 5 ms, 10 ms, 20 ms, 40 ms: each wait doubles, up to the cap. A gap is its
	// wait plus however long that request took, which on a busy machine can be
	// longer than the wait itself, so each gap is held to its own floor rather
	// than compared with the gap before it.
	for i, want := range []time.Duration{5, 10, 20, 40} {
		floor := want*time.Millisecond - 2*time.Millisecond
		if gap := at[i+1].Sub(at[i]); gap < floor {
			t.Fatalf("wait %d was %s, shorter than its %s", i+1, gap, want*time.Millisecond)
		}
	}
	if total := at[4].Sub(at[0]); total < 70*time.Millisecond || total > time.Second {
		t.Fatalf("four waits took %s", total)
	}
}

func TestStdinMessagesGoToTheServerAndItsAnswersComeBack(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/relay/v1/rpc" {
			<-req.Context().Done()
			return
		}
		var m struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
		}
		json.NewDecoder(req.Body).Decode(&m)
		if len(m.ID) == 0 {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		fmt.Fprintf(w, `{"jsonrpc":"2.0","id":%s,"result":{"echo":%q}}`, m.ID, m.Method)
	}))
	defer server.Close()
	var out lines
	r := testRelay(server.URL, t.TempDir(), &out)
	in := strings.Join([]string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`,
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		``,
		`not json at all`,
		`{"jsonrpc":"2.0","id":"abc","method":"tools/list"}`,
	}, "\n") + "\n"
	r.run(context.Background(), strings.NewReader(in))
	got := out.all()
	if len(got) != 2 {
		t.Fatalf("stdout: %v", got)
	}
	joined := strings.Join(got, "\n")
	for _, want := range []string{`"id":1,"result":{"echo":"initialize"}`, `"id":"abc","result":{"echo":"tools/list"}`} {
		if !strings.Contains(joined, want) {
			t.Fatalf("stdout lacks %s: %v", want, got)
		}
	}
}

// With the server gone, Claude Code must not come to think the MCP server
// failed: what it already knows is repeated, and a tool call says plainly
// that nothing happened.
func TestServerAwayKeepsTheStdioSideAlive(t *testing.T) {
	up := true
	var mu sync.Mutex
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		mu.Lock()
		ok := up
		mu.Unlock()
		if !ok {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		var m struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
		}
		json.NewDecoder(req.Body).Decode(&m)
		fmt.Fprintf(w, `{"jsonrpc":"2.0","id":%s,"result":{"from":"server","method":%q}}`, m.ID, m.Method)
	}))
	defer server.Close()
	var out lines
	r := testRelay(server.URL, t.TempDir(), &out)
	ctx := context.Background()
	const meta = `"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}`
	r.handle(ctx, []byte(`{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{`+meta+`}}`))
	r.handle(ctx, []byte(`{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{`+meta+`}}`))
	if r.listedAt.IsZero() {
		t.Fatal("the first tools/list was not noted")
	}
	mu.Lock()
	up = false
	mu.Unlock()

	r.handle(ctx, []byte(`{"jsonrpc":"2.0","id":3,"method":"server/discover","params":{`+meta+`}}`))
	r.handle(ctx, []byte(`{"jsonrpc":"2.0","id":"four","method":"tools/list","params":{`+meta+`}}`))
	r.handle(ctx, []byte(`{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"reply",`+meta+`}}`))
	r.handle(ctx, []byte(`{"jsonrpc":"2.0","id":6,"method":"resources/list"}`))
	r.handle(ctx, []byte(`{"jsonrpc":"2.0","method":"notifications/cancelled"}`))
	r.handle(ctx, []byte(`{"jsonrpc":"2.0","id":7,"method":"tools/list"}`))

	got := out.all()
	if len(got) != 7 {
		t.Fatalf("stdout has %d lines: %v", len(got), got)
	}
	for i, want := range []string{
		`{"jsonrpc":"2.0","id":3,"result":{"from":"server","method":"server/discover"}}`,
		`{"jsonrpc":"2.0","id":"four","result":{"from":"server","method":"tools/list"}}`,
		`"id":5,"result":{"resultType":"complete","content":[{"type":"text","text":"Lasso is not reachable`,
		`{"jsonrpc":"2.0","id":6,"error":{"code":-32000,"message":"Lasso is not reachable"}}`,
		`"id":7,"error":`,
	} {
		if !strings.Contains(got[i+2], want) {
			t.Fatalf("line %d is %s, want %s", i+2, got[i+2], want)
		}
	}
	if !strings.Contains(got[4], `"isError":true`) {
		t.Fatalf("the tool call's failure is not one the bot can read: %s", got[4])
	}
	// Every line is one whole JSON message.
	for _, line := range got {
		if !json.Valid([]byte(line)) {
			t.Fatalf("not JSON: %s", line)
		}
	}
}

func TestARefusedTokenIsSaidOnceAndNotRetried(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		calls++
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer server.Close()
	var out lines
	r := testRelay(server.URL, t.TempDir(), &out)
	r.handle(context.Background(), []byte(`{"jsonrpc":"2.0","id":1,"method":"initialize"}`))
	if calls != 1 {
		t.Fatalf("asked %d times", calls)
	}
	if got := out.all(); len(got) != 1 || !strings.Contains(got[0], `"error"`) || strings.Contains(got[0], "pb_test-token") {
		t.Fatalf("stdout: %v", got)
	}
}

// The three operations, as the server asks for them, and the refusal of any other.
func TestOperationsAreTheThreeAndNoOther(t *testing.T) {
	root := tempRoot(t)
	mustWrite(t, filepath.Join(root, ".lasso-chat", "outbox", "report.pdf"), "%PDF signed")
	mustWrite(t, filepath.Join(root, "secret.env"), "TOKEN=hunter2")

	type result struct {
		status, contentType, name string
		body                      []byte
	}
	var mu sync.Mutex
	results := map[string]result{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Header.Get("Authorization") != "Bearer pb_test-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		id := strings.TrimPrefix(req.URL.Path, "/relay/v1/ops/")
		if strings.HasSuffix(id, "/data") {
			w.Write([]byte("incoming bytes"))
			return
		}
		body, _ := io.ReadAll(req.Body)
		mu.Lock()
		results[id] = result{req.Header.Get("Lasso-Chat-Op-Status"), req.Header.Get("Content-Type"), req.Header.Get("X-Filename"), body}
		mu.Unlock()
	}))
	defer server.Close()
	r := testRelay(server.URL, root, io.Discard)
	r.cfg.environ = func(k string) string {
		return map[string]string{"PATH": os.Getenv("PATH"), "LASSO_CHAT_TOKEN": "pb_canary", "HOME": "/home/bot"}[k]
	}
	ctx := context.Background()
	get := func(id string) result {
		mu.Lock()
		defer mu.Unlock()
		return results[id]
	}

	r.operate(ctx, []byte(`{"op_id":"op_w","kind":"watch","run_id":"run_1","command":"echo \"$LASSO_JOB/$LASSO_BOT/${LASSO_CHAT_TOKEN:-unset}\"; pwd","timeout_seconds":5,"job":"disk","bot":"jess"}`))
	var watch struct {
		RunID    string `json:"run_id"`
		ExitCode int    `json:"exit_code"`
		TimedOut bool   `json:"timed_out"`
		Output   string `json:"output"`
	}
	json.Unmarshal(get("op_w").body, &watch)
	if get("op_w").status != "ok" || watch.RunID != "run_1" || watch.ExitCode != 0 || watch.Output != "disk/jess/unset\n"+root+"\n" {
		t.Fatalf("watch: %s %s", get("op_w").status, get("op_w").body)
	}

	r.operate(ctx, []byte(`{"op_id":"op_in","kind":"write","message_id":"m_abc","name":"../../notes.txt","size":14}`))
	if got := get("op_in"); got.status != "ok" || string(got.body) != `{"path":".lasso-chat/inbox/m_abc/notes.txt"}` {
		t.Fatalf("write: %s %s", got.status, got.body)
	}
	if saved, _ := os.ReadFile(filepath.Join(root, ".lasso-chat/inbox/m_abc/notes.txt")); string(saved) != "incoming bytes" {
		t.Fatalf("saved %q", saved)
	}
	r.operate(ctx, []byte(`{"op_id":"op_bad","kind":"write","message_id":"../../etc","name":"x","size":14}`))
	if got := get("op_bad"); got.status != "error" || !bytes.Contains(got.body, []byte("message id")) {
		t.Fatalf("write to a bad message id: %s %s", got.status, got.body)
	}

	r.operate(ctx, []byte(`{"op_id":"op_out","kind":"read","path":"report.pdf","max_bytes":1000}`))
	if got := get("op_out"); got.status != "ok" || got.contentType != "application/octet-stream" || got.name != "report.pdf" || string(got.body) != "%PDF signed" {
		t.Fatalf("read: %+v", got)
	}
	for i, path := range []string{"../../secret.env", filepath.Join(root, "secret.env"), "/etc/passwd"} {
		id := fmt.Sprintf("op_esc%d", i)
		r.operate(ctx, []byte(fmt.Sprintf(`{"op_id":%q,"kind":"read","path":%q,"max_bytes":1000}`, id, path)))
		if got := get(id); got.status != "error" || bytes.Contains(got.body, []byte("hunter2")) {
			t.Fatalf("read of %q: %s %s", path, got.status, got.body)
		}
	}

	// Anything else the server asks is refused, whatever it is.
	for i, kind := range []string{"exec", "delete", "read_any", "", "WATCH"} {
		id := fmt.Sprintf("op_no%d", i)
		r.operate(ctx, []byte(fmt.Sprintf(`{"op_id":%q,"kind":%q,"command":"touch pwned","path":"/etc/passwd"}`, id, kind)))
		if got := get(id); got.status != "error" || !bytes.Contains(got.body, []byte("does not do that")) {
			t.Fatalf("kind %q: %s %s", kind, got.status, got.body)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "pwned")); err == nil {
		t.Fatal("a refused operation ran")
	}
}
