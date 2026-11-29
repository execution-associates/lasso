package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSanitizeModTree(t *testing.T) {
	in := `{"type":"Box","props":{"gap":1,"onClick":"x","style":{"a":1},"bad-key":2},
	  "press":{"handle":3},
	  "children":[
	    {"type":"Text","props":{"bold":true},"children":["hi <b>x</b>"]},
	    {"type":"Script","children":[{"type":"Text","children":["kept"]}]},
	    {"type":"Script"},
	    {"type":"Button","props":{"key":"bad key!","label":"Go"}},
	    {"type":"Button","props":{"key":"inc","label":"+1"}}
	  ]}`
	out, err := sanitizeModTree(json.RawMessage(in))
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(out)
	got := string(b)
	for _, bad := range []string{"press", "style", "onClick", "bad-key", "Script", "bad key"} {
		if strings.Contains(got, bad) {
			t.Errorf("%q survived: %s", bad, got)
		}
	}
	for _, want := range []string{`"gap":1`, `"hi `, `"kept"`, `"key":"inc"`} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %s in %s", want, got)
		}
	}
}

func TestSanitizeModTreeCaps(t *testing.T) {
	deep := strings.Repeat(`{"type":"Box","children":[`, 100) + `"x"` + strings.Repeat(`]}`, 100)
	out, err := sanitizeModTree(json.RawMessage(deep))
	if err != nil {
		t.Fatal(err)
	}
	if b, _ := json.Marshal(out); strings.Contains(string(b), `"x"`) {
		t.Fatal("text below the depth cap survived")
	}
}

func writeModPane(t *testing.T, dir string, rev int64, beat time.Time) {
	t.Helper()
	b, _ := json.Marshal(map[string]any{
		"v": 1, "mod": "lasso-panes", "id": "session", "title": "Session",
		"rev": rev, "beat": beat.UnixMilli(),
		"tree": map[string]any{"type": "Button", "props": map[string]any{"key": "inc", "label": "+1"}},
	})
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "session.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestModPanesListAndPress(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	be := &localBackend{}
	dir, err := modPanesDir(be, "w1:p2")
	if err != nil {
		t.Fatal(err)
	}
	writeModPane(t, dir, 3, time.Now())
	if err := os.WriteFile(filepath.Join(dir, "junk.json"), []byte(`{"v":9}`), 0o600); err != nil {
		t.Fatal(err)
	}

	panes, err := readModPanes(be, dir, time.Now())
	if err != nil || len(panes) != 1 || panes[0].Rev != 3 || panes[0].Stale {
		t.Fatalf("panes = %+v, %v", panes, err)
	}

	press := func(rev int64) int {
		body, _ := json.Marshal(modPanePressReq{Pane: "w1:p2", Mod: "lasso-panes", ID: "session", Key: "inc", Rev: rev})
		req := httptest.NewRequest(http.MethodPost, "/api/mod-panes/press", strings.NewReader(string(body)))
		rec := httptest.NewRecorder()
		setDefaultBackend(be)
		serveModPanePress(rec, req)
		return rec.Code
	}
	if c := press(2); c != http.StatusConflict {
		t.Fatalf("stale rev: %d", c)
	}
	if c := press(3); c != http.StatusOK {
		t.Fatalf("press: %d", c)
	}
	b, _ := os.ReadFile(filepath.Join(dir, modPanePressFile))
	if !strings.Contains(string(b), `"key":"inc"`) || !strings.Contains(string(b), `"nonce"`) {
		t.Fatalf("presses = %s", b)
	}

	// A pane whose session stopped beating takes no presses.
	writeModPane(t, dir, 3, time.Now().Add(-time.Minute))
	if c := press(3); c != http.StatusConflict {
		t.Fatalf("stale beat: %d", c)
	}

	if _, err := modPanesDir(be, "../etc"); err == nil {
		t.Fatal("a path in the pane id was accepted")
	}
}
