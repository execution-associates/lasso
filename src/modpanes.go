package main

import (
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"sort"
	"strings"
	"time"
)

// Mod panes: a Claude Code mod's side pane, mirrored into lasso's Panes tab.
//
// The mod (claude-plugin/lasso-panes) writes each pane as plain data to
// ~/.lasso/mod-panes/<HERDR_PANE_ID>/<pane>.json on the host its session runs
// on, and reads presses back from presses.jsonl in the same folder. Files, not
// a request to lasso, because a machine lasso drives is never a client of
// lasso: lasso reads and writes that folder through the host's Backend like
// any other file. The tree is written by an agent, so it is untrusted data:
// sanitizeModTree keeps only the elements and props the renderer knows, and
// the renderer (ModPanesTab.tsx) draws text as text and nothing else.

const (
	modPaneWireVersion = 1
	modPaneMaxFile     = 256 << 10
	modPaneMaxNodes    = 2000
	modPaneMaxDepth    = 32
	modPaneMaxText     = 100_000
	// A pane whose beat is older than this is drawn as stale: the session
	// ended or the mod unloaded without removing its file.
	modPaneStaleAfter = 5 * time.Second
	modPanePressKeep  = 64
	modPanePressFile  = "presses.jsonl"
)

var (
	modPaneIDRE   = regexp.MustCompile(`^[A-Za-z0-9:_-]{1,64}$`)
	modPaneNameRE = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	modPaneKeyRE  = regexp.MustCompile(`^[A-Za-z0-9:._-]{1,100}$`)
)

// The elements the Panes tab draws. Anything else is dropped with its
// subtree's text kept, as a surface draws an element it does not know as a
// fragment.
var modPaneTypes = map[string]bool{"Box": true, "Text": true, "Button": true, "Code": true}

// The props each element keeps. An allowlist, not a filter: the renderer maps
// these by name and never spreads what it is handed.
var modPaneProps = map[string]map[string]bool{
	"Box": modPropSet("flexDirection", "gap", "padding", "paddingX", "paddingY",
		"marginTop", "marginBottom", "justifyContent", "alignItems", "flexGrow",
		"flexWrap", "borderStyle", "borderColor", "backgroundColor"),
	"Text":   modPropSet("bold", "italic", "underline", "strikethrough", "dimColor", "color", "backgroundColor", "mono"),
	"Button": modPropSet("key", "label", "variant", "dimColor"),
	"Code":   modPropSet("language", "code"),
}

func modPropSet(names ...string) map[string]bool {
	m := make(map[string]bool, len(names))
	for _, n := range names {
		m[n] = true
	}
	return m
}

type modPane struct {
	Mod   string          `json:"mod"`
	ID    string          `json:"id"`
	Title string          `json:"title"`
	Rev   int64           `json:"rev"`
	Beat  int64           `json:"beat"`
	Stale bool            `json:"stale"`
	Tree  json.RawMessage `json:"tree"`
}

type modPaneFile struct {
	V     int             `json:"v"`
	Mod   string          `json:"mod"`
	ID    string          `json:"id"`
	Title string          `json:"title"`
	Rev   int64           `json:"rev"`
	Beat  int64           `json:"beat"`
	Tree  json.RawMessage `json:"tree"`
}

func modPanesDir(be Backend, pane string) (string, error) {
	if !modPaneIDRE.MatchString(pane) {
		return "", errors.New("pane must be a herdr pane id")
	}
	home, err := be.HomeDir()
	if err != nil {
		return "", err
	}
	return path.Join(home, ".lasso", "mod-panes", pane), nil
}

// sanitizeModTree rebuilds the tree from scratch: known element types, props
// whose values are strings, numbers or booleans, text as strings, and caps on
// nodes, depth and total text. Nothing of the input is passed through as-is.
func sanitizeModTree(raw json.RawMessage) (any, error) {
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		return nil, err
	}
	nodes, text := 0, 0
	var walk func(v any, depth int) any
	walk = func(v any, depth int) any {
		nodes++
		if nodes > modPaneMaxNodes || depth > modPaneMaxDepth {
			return nil
		}
		switch x := v.(type) {
		case string:
			text += len(x)
			if text > modPaneMaxText {
				return nil
			}
			return x
		case float64, bool:
			return x
		case []any:
			out := make([]any, 0, len(x))
			for _, c := range x {
				if w := walk(c, depth+1); w != nil {
					out = append(out, w)
				}
			}
			return out
		case map[string]any:
			typ, _ := x["type"].(string)
			var kids []any
			if c, ok := x["children"].([]any); ok {
				for _, k := range c {
					if w := walk(k, depth+1); w != nil {
						kids = append(kids, w)
					}
				}
			}
			if !modPaneTypes[typ] {
				// Unknown element: a fragment of its children.
				if len(kids) == 0 {
					return nil
				}
				return map[string]any{"children": kids}
			}
			props := map[string]any{}
			if p, ok := x["props"].(map[string]any); ok {
				for k, pv := range p {
					if !modPaneProps[typ][k] {
						continue
					}
					switch pv := pv.(type) {
					case string:
						if len(pv) <= 200 {
							props[k] = pv
						}
					case float64, bool:
						props[k] = pv
					}
				}
			}
			if typ == "Button" {
				k, _ := props["key"].(string)
				if !modPaneKeyRE.MatchString(k) {
					delete(props, "key")
				}
			}
			out := map[string]any{"type": typ}
			if len(props) > 0 {
				out["props"] = props
			}
			if len(kids) > 0 {
				out["children"] = kids
			}
			return out
		}
		return nil
	}
	return walk(v, 0), nil
}

func readModPanes(be Backend, dir string, now time.Time) ([]modPane, error) {
	ents, err := be.ReadDir(dir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return []modPane{}, nil
		}
		return nil, err
	}
	out := []modPane{}
	for _, e := range ents {
		if e.Dir || !strings.HasSuffix(e.Name, ".json") || e.Size > modPaneMaxFile {
			continue
		}
		p, ok := readModPane(be, path.Join(dir, e.Name), now)
		if ok {
			out = append(out, p)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Mod != out[j].Mod {
			return out[i].Mod < out[j].Mod
		}
		return out[i].ID < out[j].ID
	})
	return out, nil
}

func readModPane(be Backend, file string, now time.Time) (modPane, bool) {
	b, err := be.ReadFile(file)
	if err != nil || len(b) > modPaneMaxFile {
		return modPane{}, false
	}
	var f modPaneFile
	if json.Unmarshal(b, &f) != nil || f.V != modPaneWireVersion ||
		!modPaneNameRE.MatchString(f.Mod) || !modPaneNameRE.MatchString(f.ID) {
		return modPane{}, false
	}
	tree, err := sanitizeModTree(f.Tree)
	if err != nil {
		return modPane{}, false
	}
	tb, _ := json.Marshal(tree)
	title := f.Title
	if len(title) > 80 {
		title = title[:80]
	}
	if title == "" {
		title = f.ID
	}
	return modPane{
		Mod: f.Mod, ID: f.ID, Title: title, Rev: f.Rev, Beat: f.Beat,
		Stale: now.Sub(time.UnixMilli(f.Beat)) > modPaneStaleAfter,
		Tree:  tb,
	}, true
}

// GET /api/mod-panes?pane=<herdr pane id>[&host=<host>]
func serveModPanes(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "GET required", http.StatusMethodNotAllowed)
		return
	}
	be, err := reqBackend(r, "")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	dir, err := modPanesDir(be, r.URL.Query().Get("pane"))
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	panes, err := readModPanes(be, dir, time.Now())
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	writeJSON(w, map[string]any{"host": be.Name(), "panes": panes})
}

type modPanePressReq struct {
	Host string `json:"host"`
	Pane string `json:"pane"`
	Mod  string `json:"mod"`
	ID   string `json:"id"`
	Key  string `json:"key"`
	Rev  int64  `json:"rev"`
}

// POST /api/mod-panes/press {host, pane, mod, id, key, rev}: one line onto
// the pane folder's presses.jsonl, which the mod reads on its next beat. A
// press on a drawing older than the one on disk is refused (409): the button
// under the pointer may no longer mean what it showed.
func serveModPanePress(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST required", http.StatusMethodNotAllowed)
		return
	}
	var req modPanePressReq
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if !modPaneNameRE.MatchString(req.Mod) || !modPaneNameRE.MatchString(req.ID) || !modPaneKeyRE.MatchString(req.Key) {
		http.Error(w, "mod, id and key are required", http.StatusBadRequest)
		return
	}
	be, err := reqBackend(r, req.Host)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	dir, err := modPanesDir(be, req.Pane)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	now := time.Now()
	panes, err := readModPanes(be, dir, now)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	var cur *modPane
	for i := range panes {
		if panes[i].Mod == req.Mod && panes[i].ID == req.ID {
			cur = &panes[i]
		}
	}
	switch {
	case cur == nil:
		http.Error(w, "no such pane", http.StatusNotFound)
		return
	case cur.Stale:
		http.Error(w, "that pane's session is not running", http.StatusConflict)
		return
	case cur.Rev != req.Rev:
		http.Error(w, "the pane changed; press again", http.StatusConflict)
		return
	}
	line, _ := json.Marshal(map[string]any{
		"mod": req.Mod, "id": req.ID, "key": req.Key, "rev": req.Rev,
		"at": now.UnixMilli(), "nonce": randHex(12),
	})
	file := path.Join(dir, modPanePressFile)
	var lines []string
	if b, err := be.ReadFile(file); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			if l != "" {
				lines = append(lines, l)
			}
		}
	}
	// The mod dedupes by nonce, so trimming the oldest lines never replays one.
	lines = append(lines, string(line))
	if len(lines) > modPanePressKeep {
		lines = lines[len(lines)-modPanePressKeep:]
	}
	if err := be.WriteFile(file, []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	writeJSON(w, map[string]any{"ok": true})
}
