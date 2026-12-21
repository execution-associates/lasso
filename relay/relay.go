package main

// lasso-chat-relay: the small program Claude Code spawns as a bot's stdio MCP
// server. Each JSON-RPC message it reads on stdin is
// posted to the Chat server, whose answer it writes to stdout; and it holds
// one stream on which the server pushes what the session should be told and
// the three things that can only be done where the bot lives (ops.go).
//
// It logs to stderr only, and never a token or a message's body.

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// protocol is what this relay speaks to the server. The server accepts any
// relay of its own major version.
const protocol = "1.1"

const (
	backoffMin = 500 * time.Millisecond
	backoffMax = 10 * time.Second
	// A stream that says nothing for this long (the server sends a keepalive
	// every 15 s) is taken for dead and opened again.
	streamSilence = 45 * time.Second
	// After another session for the bot took over, how long before this one asks again.
	replacedWait = 30 * time.Second
	// While the server cannot tell yet which terminal the bot runs in.
	unknownWait = 3 * time.Second
	maxLine     = 16 * 1024 * 1024
)

type config struct {
	url     string
	token   string
	dir     string
	session string
	// Test seams.
	backoffMin time.Duration
	backoffMax time.Duration
	environ    func(string) string
}

type relay struct {
	cfg    config
	client *http.Client

	outMu sync.Mutex
	out   io.Writer

	mu sync.Mutex
	// Discovery (initialize for Claude channels) and tools/list while the server is away.
	cache map[string]json.RawMessage
	// When Claude Code first listed the tools.
	listedAt time.Time
	// The last frame handled, and the server process it came from.
	epoch  string
	lastID string
	seq    int64
	// Frames handled whose acknowledgement the server has not taken yet.
	unacked []ack
}

type ack struct {
	ID      string `json:"id"`
	EventID *int64 `json:"event_id,omitempty"`
}

func logf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "lasso-chat-relay: "+format+"\n", args...)
}

func newSession() string {
	b := make([]byte, 12)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func newRelay(cfg config, out io.Writer) *relay {
	if cfg.backoffMin == 0 {
		cfg.backoffMin = backoffMin
	}
	if cfg.backoffMax == 0 {
		cfg.backoffMax = backoffMax
	}
	if cfg.environ == nil {
		cfg.environ = os.Getenv
	}
	return &relay{
		cfg: cfg,
		out: out,
		// No overall timeout: the stream is long-lived. Each call sets its own.
		client: &http.Client{Transport: &http.Transport{
			MaxIdleConns:          4,
			IdleConnTimeout:       60 * time.Second,
			ResponseHeaderTimeout: 60 * time.Second,
		}},
		cache: map[string]json.RawMessage{},
	}
}

// write puts one JSON-RPC message on stdout, whole and alone on its line.
func (r *relay) write(line []byte) {
	r.outMu.Lock()
	defer r.outMu.Unlock()
	r.out.Write(append(bytes.TrimRight(line, "\r\n"), '\n'))
}

func (r *relay) request(ctx context.Context, method, path string, body io.Reader) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, r.cfg.url+path, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+r.cfg.token)
	req.Header.Set("Lasso-Chat-Relay-Protocol", protocol)
	req.Header.Set("Lasso-Chat-Relay-Session", r.cfg.session)
	// The terminal this session runs in: the server hands the bot's events
	// only to a relay in the bot's own terminal.
	if term := r.cfg.environ("HC_TERMINAL_ID"); term != "" {
		req.Header.Set("Lasso-Chat-Relay-Terminal", term)
	}
	return req, nil
}

// ---- stdin: Claude Code's messages, posted to the server ------------------

type envelope struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
}

func hasID(id json.RawMessage) bool {
	return len(id) > 0 && string(id) != "null"
}

// post sends one message and returns the server's answer: nil for a
// notification. An error means the server could not be reached or would not
// answer; nothing is known to have been done.
func (r *relay) post(ctx context.Context, line []byte, timeout time.Duration) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := r.request(ctx, http.MethodPost, "/relay/v1/rpc", bytes.NewReader(line))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, maxLine))
	if err != nil {
		return nil, err
	}
	switch {
	case res.StatusCode == http.StatusNoContent:
		return nil, nil
	case res.StatusCode == http.StatusOK:
		return body, nil
	case res.StatusCode == http.StatusUnauthorized:
		return nil, errToken
	default:
		return nil, fmt.Errorf("the server answered %d", res.StatusCode)
	}
}

// handle carries one line from stdin to the server and its answer back. When
// the server is away, the stdio side stays alive: discovery and the tool
// list are answered from what the server last said, and a tool call gets an
// error the bot can read.
func (r *relay) handle(ctx context.Context, line []byte) {
	var msg envelope
	if json.Unmarshal(line, &msg) != nil {
		return
	}
	isRequest := msg.Method != "" && hasID(msg.ID)
	// A tool call is tried once: tried again, a reply could be sent twice.
	// Discovery is worth waiting for, since without it the client gives up on
	// the server altogether.
	attempts, timeout := 1, 120*time.Second
	if isRequest && msg.Method != "tools/call" {
		attempts, timeout = 6, 20*time.Second
	}
	var answer []byte
	var err error
	wait := r.cfg.backoffMin
	for i := 0; i < attempts; i++ {
		if answer, err = r.post(ctx, line, timeout); err == nil || ctx.Err() != nil {
			break
		}
		// A refused token does not get better by asking again.
		if errors.Is(err, errToken) {
			break
		}
		if r.cached(msg.Method) != nil {
			break
		}
		if i+1 < attempts {
			select {
			case <-ctx.Done():
			case <-time.After(wait):
			}
			wait = min(wait*2, r.cfg.backoffMax)
		}
	}
	if err == nil {
		if answer != nil {
			r.remember(msg.Method, answer)
			r.write(answer)
		}
		return
	}
	if ctx.Err() != nil || !isRequest {
		return
	}
	logf("%s was not answered: %v", msg.Method, err)
	id := string(msg.ID)
	cached := r.cached(msg.Method)
	switch {
	case errors.Is(err, errToken):
		// A rejected credential must not grant access to cached results.
	case (cached != nil || msg.Method == "tools/call") && r.cached("initialize") == nil && !modernRequest(line):
		// No modern cache entry applies. Only Claude channels have a
		// successful initialize instead of per-request metadata.
	case msg.Method == "tools/call":
		r.write([]byte(`{"jsonrpc":"2.0","id":` + id + `,"result":{"resultType":"complete","content":[{"type":"text","text":"Lasso is not reachable right now, so nothing was sent. Try again shortly."}],"isError":true}}`))
		return
	case cached != nil:
		r.write([]byte(`{"jsonrpc":"2.0","id":` + id + `,"result":` + string(cached) + `}`))
		return
	}
	r.write([]byte(`{"jsonrpc":"2.0","id":` + id + `,"error":{"code":-32000,"message":"Lasso is not reachable"}}`))
}

func modernRequest(line []byte) bool {
	var request struct {
		Params struct {
			Meta struct {
				Version      string                     `json:"io.modelcontextprotocol/protocolVersion"`
				Capabilities map[string]json.RawMessage `json:"io.modelcontextprotocol/clientCapabilities"`
			} `json:"_meta"`
		} `json:"params"`
	}
	return json.Unmarshal(line, &request) == nil && request.Params.Meta.Version == "2026-07-28" && request.Params.Meta.Capabilities != nil
}

func (r *relay) cached(method string) json.RawMessage {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.cache[method]
}

// remember keeps discovery and the tool list, and notes when
// the tools were first listed: the server counts its settle time from there.
func (r *relay) remember(method string, answer []byte) {
	if method != "server/discover" && method != "initialize" && method != "tools/list" {
		return
	}
	var parsed struct {
		Result json.RawMessage `json:"result"`
	}
	if json.Unmarshal(answer, &parsed) != nil || len(parsed.Result) == 0 {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.cache[method] = parsed.Result
	if method == "tools/list" && r.listedAt.IsZero() {
		r.listedAt = time.Now()
	}
}

// ---- the stream: what the server pushes ------------------------------------

type frame struct {
	id    string
	event string
	data  []byte
}

type closed struct {
	Reason  string `json:"reason"`
	Message string `json:"message"`
}

var (
	errStop  = errors.New("stop")
	errToken = errors.New("the server refused this bot's token (check LASSO_CHAT_TOKEN)")
)

// stream holds the server's stream open for as long as ctx lives, opening it
// again whenever it ends: at once the first time, then after 0.5 s, 1 s, 2 s
// and so on up to 10 s. A connection that got as far as the server's greeting
// starts the wait over.
func (r *relay) stream(ctx context.Context) {
	wait := r.cfg.backoffMin
	for ctx.Err() == nil {
		greeted, pause, err := r.streamOnce(ctx)
		if errors.Is(err, errStop) {
			return
		}
		if greeted {
			wait = r.cfg.backoffMin
		}
		if pause == 0 {
			pause = wait
			wait = min(wait*2, r.cfg.backoffMax)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(pause):
		}
	}
}

// streamOnce is one connection. It reports whether the server greeted it, and
// how long to wait before the next when that is not the usual backoff.
func (r *relay) streamOnce(ctx context.Context) (greeted bool, pause time.Duration, err error) {
	// What was handled and not yet acknowledged goes first: the server must
	// know of it before it decides what to send again.
	if err := r.flushAcks(ctx); err != nil {
		return false, 0, err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	path := "/relay/v1/stream"
	r.mu.Lock()
	if !r.listedAt.IsZero() {
		path += "?ready_ms=" + strconv.FormatInt(time.Since(r.listedAt).Milliseconds(), 10)
	}
	last := r.lastID
	r.mu.Unlock()
	req, err := r.request(ctx, http.MethodGet, path, nil)
	if err != nil {
		return false, 0, err
	}
	req.Header.Set("Accept", "text/event-stream")
	if last != "" {
		req.Header.Set("Last-Event-ID", last)
	}
	res, err := r.client.Do(req)
	if err != nil {
		return false, 0, err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized {
		logf("the server refused this bot's token (check LASSO_CHAT_TOKEN)")
		return false, r.cfg.backoffMax, nil
	}
	if res.StatusCode != http.StatusOK {
		return false, 0, fmt.Errorf("the stream answered %d", res.StatusCode)
	}
	// Silence means a dead connection: the watchdog ends the read.
	watchdog := time.AfterFunc(streamSilence, cancel)
	defer watchdog.Stop()

	reader := bufio.NewReaderSize(res.Body, 64*1024)
	var f frame
	for {
		line, err := reader.ReadBytes('\n')
		if err != nil {
			return greeted, 0, err
		}
		watchdog.Reset(streamSilence)
		line = bytes.TrimRight(line, "\r\n")
		switch {
		case len(line) == 0:
			if f.event != "" {
				if f.event == "hello" {
					greeted = true
				}
				if pause, err := r.frame(ctx, f); err != nil || pause != 0 {
					return greeted, pause, err
				}
			}
			f = frame{}
		case bytes.HasPrefix(line, []byte("id: ")):
			f.id = string(line[4:])
		case bytes.HasPrefix(line, []byte("event: ")):
			f.event = string(line[7:])
		case bytes.HasPrefix(line, []byte("data: ")):
			f.data = append(f.data, line[6:]...)
		}
	}
}

// frame handles one thing the server pushed. A frame already handled (the
// stream was opened again and the server sent it once more) is passed over.
func (r *relay) frame(ctx context.Context, f frame) (time.Duration, error) {
	switch f.event {
	case "hello":
		var hello struct {
			Epoch string `json:"epoch"`
		}
		json.Unmarshal(f.data, &hello)
		r.mu.Lock()
		if hello.Epoch != r.epoch {
			// Another server process: its numbering starts over.
			r.epoch, r.seq, r.lastID = hello.Epoch, 0, ""
		}
		r.mu.Unlock()
		return 0, nil
	case "closed":
		var c closed
		json.Unmarshal(f.data, &c)
		if c.Reason == "too_old" {
			logf("this relay is not one the server can speak to: update lasso-chat-relay (or the server)")
			return 0, errStop
		}
		if c.Reason == "terminal_unknown" {
			return unknownWait, nil
		}
		if c.Reason == "not_bot_session" {
			logf("this session is not the bot's own (%s); it gets none of the bot's events. Asking again in %s", c.Message, replacedWait)
			return replacedWait, nil
		}
		logf("another session for this bot connected; asking again in %s", replacedWait)
		return replacedWait, nil
	case "message", "op":
	default:
		return 0, nil
	}
	epoch, seq, ok := splitID(f.id)
	r.mu.Lock()
	if !ok || epoch != r.epoch || seq <= r.seq {
		r.mu.Unlock()
		return 0, nil
	}
	r.seq, r.lastID = seq, f.id
	r.mu.Unlock()

	if f.event == "message" {
		var m struct {
			RPC     json.RawMessage `json:"rpc"`
			EventID *int64          `json:"event_id"`
		}
		if json.Unmarshal(f.data, &m) != nil || len(m.RPC) == 0 {
			return 0, nil
		}
		// Written to Claude Code first, acknowledged second: the server counts
		// the event delivered only once this says so.
		r.write(m.RPC)
		r.acknowledge(ctx, ack{ID: f.id, EventID: m.EventID})
		return 0, nil
	}
	r.acknowledge(ctx, ack{ID: f.id})
	go r.operate(ctx, f.data)
	return 0, nil
}

func splitID(id string) (string, int64, bool) {
	epoch, n, found := strings.Cut(id, ":")
	seq, err := strconv.ParseInt(n, 10, 64)
	return epoch, seq, found && err == nil
}

// acknowledge tells the server a frame was handled. One that does not get
// through is kept and sent before the stream is next opened.
func (r *relay) acknowledge(ctx context.Context, a ack) {
	if r.sendAck(ctx, a) != nil {
		r.mu.Lock()
		r.unacked = append(r.unacked, a)
		r.mu.Unlock()
	}
}

func (r *relay) sendAck(ctx context.Context, a ack) error {
	body, _ := json.Marshal(a)
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := r.request(ctx, http.MethodPost, "/relay/v1/ack", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := r.client.Do(req)
	if err != nil {
		return err
	}
	io.Copy(io.Discard, res.Body)
	res.Body.Close()
	if res.StatusCode >= 500 {
		return fmt.Errorf("the ack answered %d", res.StatusCode)
	}
	return nil
}

func (r *relay) flushAcks(ctx context.Context) error {
	for {
		r.mu.Lock()
		if len(r.unacked) == 0 {
			r.mu.Unlock()
			return nil
		}
		next := r.unacked[0]
		r.mu.Unlock()
		if err := r.sendAck(ctx, next); err != nil {
			return err
		}
		r.mu.Lock()
		r.unacked = r.unacked[1:]
		r.mu.Unlock()
	}
}

// ---- local operations ------------------------------------------------------

type operation struct {
	OpID string `json:"op_id"`
	Kind string `json:"kind"`
	// watch
	RunID          string `json:"run_id"`
	Command        string `json:"command"`
	TimeoutSeconds int    `json:"timeout_seconds"`
	Job            string `json:"job"`
	Bot            string `json:"bot"`
	// write
	MessageID string `json:"message_id"`
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	// read
	Path     string `json:"path"`
	MaxBytes int64  `json:"max_bytes"`
}

// operate does one of the three things the server may ask for, and reports
// how it went. Anything else is refused.
func (r *relay) operate(ctx context.Context, data []byte) {
	var op operation
	if json.Unmarshal(data, &op) != nil || op.OpID == "" {
		return
	}
	switch op.Kind {
	case "watch":
		timeout := time.Duration(op.TimeoutSeconds) * time.Second
		if timeout <= 0 || timeout > 15*time.Minute {
			timeout = 2 * time.Minute
		}
		result := runCommand(op.Command, r.cfg.dir, timeout, commandEnv(r.cfg.environ, op.Job, op.Bot))
		body, _ := json.Marshal(struct {
			RunID string `json:"run_id"`
			runResult
		}{op.RunID, result})
		r.report(ctx, op.OpID, "ok", "application/json", bytes.NewReader(body), int64(len(body)), "")
	case "write":
		path, err := r.fetchInto(ctx, op)
		if err != nil {
			r.fail(ctx, op.OpID, err)
			return
		}
		body, _ := json.Marshal(map[string]string{"path": path})
		r.report(ctx, op.OpID, "ok", "application/json", bytes.NewReader(body), int64(len(body)), "")
	case "read":
		f, size, err := outboxFile(r.cfg.dir, op.Path, op.MaxBytes)
		if err != nil {
			r.fail(ctx, op.OpID, err)
			return
		}
		defer f.Close()
		r.report(ctx, op.OpID, "ok", "application/octet-stream", f, size, localName(f.Name()))
	default:
		r.fail(ctx, op.OpID, errConfined{"this relay does not do that"})
	}
}

// fetchInto gets an incoming attachment's bytes from the server and saves them
// in the inbox.
func (r *relay) fetchInto(ctx context.Context, op operation) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	req, err := r.request(ctx, http.MethodGet, "/relay/v1/ops/"+url.PathEscape(op.OpID)+"/data", nil)
	if err != nil {
		return "", errConfined{"the file could not be fetched"}
	}
	res, err := r.client.Do(req)
	if err != nil {
		return "", errConfined{"the file could not be fetched"}
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK || op.Size <= 0 {
		return "", errConfined{"the file could not be fetched"}
	}
	return saveInbox(r.cfg.dir, op.MessageID, op.Name, res.Body, op.Size)
}

func (r *relay) fail(ctx context.Context, opID string, err error) {
	msg := "it failed"
	var confined errConfined
	if errors.As(err, &confined) {
		msg = confined.msg
	}
	body, _ := json.Marshal(map[string]string{"error": msg})
	r.report(ctx, opID, "error", "application/json", bytes.NewReader(body), int64(len(body)), "")
}

// report posts an operation's result. A watch's is tried a few times, since
// the command has already run; a file's goes once.
func (r *relay) report(ctx context.Context, opID, status, contentType string, body io.Reader, size int64, name string) {
	seeker, again := body.(io.Seeker)
	_, isFile := body.(*os.File)
	attempts := 5
	if isFile || !again {
		attempts = 1
	}
	wait := r.cfg.backoffMin
	for i := 0; i < attempts && ctx.Err() == nil; i++ {
		if i > 0 {
			seeker.Seek(0, io.SeekStart)
			select {
			case <-ctx.Done():
				return
			case <-time.After(wait):
			}
			wait = min(wait*2, r.cfg.backoffMax)
		}
		reqCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		req, err := r.request(reqCtx, http.MethodPost, "/relay/v1/ops/"+url.PathEscape(opID), body)
		if err != nil {
			cancel()
			return
		}
		req.ContentLength = size
		req.Header.Set("Content-Type", contentType)
		req.Header.Set("Lasso-Chat-Op-Status", status)
		if name != "" {
			req.Header.Set("X-Filename", url.PathEscape(name))
		}
		res, err := r.client.Do(req)
		cancel()
		if err == nil {
			io.Copy(io.Discard, res.Body)
			res.Body.Close()
			if res.StatusCode < 500 {
				return
			}
		}
	}
	logf("an operation's result was not reported (the server could not be reached)")
}

// run is the relay's whole life: the stream beside it, stdin until it closes.
func (r *relay) run(ctx context.Context, in io.Reader) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go r.stream(ctx)
	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 64*1024), maxLine)
	var inflight sync.WaitGroup
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		copied := append([]byte(nil), line...)
		inflight.Add(1)
		go func() {
			defer inflight.Done()
			r.handle(ctx, copied)
		}()
	}
	// stdin closed: the session is over. What is in flight gets a moment.
	finished := make(chan struct{})
	go func() { inflight.Wait(); close(finished) }()
	select {
	case <-finished:
	case <-time.After(2 * time.Second):
	}
}
