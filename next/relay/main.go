package main

import (
	"context"
	"os"
	"os/signal"
	"path/filepath"
	"runtime/debug"
	"strings"
	"syscall"
)

func main() {
	// A relay sits beside a bot for as long as the bot runs: it is kept small.
	debug.SetGCPercent(50)
	debug.SetMemoryLimit(12 << 20)

	if len(os.Args) > 1 && (os.Args[1] == "--version" || os.Args[1] == "version") {
		os.Stdout.WriteString("parley-relay, relay protocol " + protocol + "\n")
		return
	}
	cfg := config{
		url:     strings.TrimRight(os.Getenv("PARLEY_URL"), "/"),
		token:   os.Getenv("PARLEY_BOT_TOKEN"),
		dir:     os.Getenv("PARLEY_BOT_DIR"),
		session: newSession(),
	}
	if cfg.url == "" || cfg.token == "" {
		logf("set PARLEY_URL and PARLEY_BOT_TOKEN. Claude Code runs this from a bot's .mcp.json, not you.")
		os.Exit(2)
	}
	if cfg.dir == "" {
		cfg.dir, _ = os.Getwd()
	}
	if abs, err := filepath.Abs(cfg.dir); err == nil {
		cfg.dir = abs
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	done := make(chan struct{})
	go func() {
		newRelay(cfg, os.Stdout).run(ctx, os.Stdin)
		close(done)
	}()
	select {
	case <-done:
	case <-ctx.Done():
	}
}
