package main

import (
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

//go:embed all:web
var webFS embed.FS

const Port = 47831

var (
	outDir string
	mu     sync.Mutex
	files  = map[string]*os.File{}
	paths  = map[string]string{}
	nextID = 1
)

func initOutDir() {
	home, _ := os.UserHomeDir()
	outDir = filepath.Join(home, "Videos", "ReelCutter")
	if v := os.Getenv("REELCUTTER_OUT"); v != "" {
		outDir = v
	}
	os.MkdirAll(outDir, 0755)
}

func uniquePath(name string) string {
	name = strings.Map(func(r rune) rune {
		if strings.ContainsRune(`\/:*?"<>|`, r) || r < 32 {
			return ' '
		}
		return r
	}, name)
	if name == "" {
		name = "reel.mp4"
	}
	p := filepath.Join(outDir, name)
	ext := filepath.Ext(name)
	base := strings.TrimSuffix(name, ext)
	for i := 2; ; i++ {
		if _, err := os.Stat(p); os.IsNotExist(err) {
			return p
		}
		p = filepath.Join(outDir, fmt.Sprintf("%s (%d)%s", base, i, ext))
	}
}

func jsonOut(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(v)
}

func newMux() *http.ServeMux {
	mime.AddExtensionType(".woff2", "font/woff2")
	mime.AddExtensionType(".js", "text/javascript")
	mime.AddExtensionType(".mjs", "text/javascript")
	mime.AddExtensionType(".wasm", "application/wasm")
	sub, _ := fs.Sub(webFS, "web")
	mux := http.NewServeMux()
	fileServer := http.FileServer(http.FS(sub))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Cross-Origin-Opener-Policy", "same-origin")
		w.Header().Set("Cross-Origin-Embedder-Policy", "credentialless")
		fileServer.ServeHTTP(w, r)
	})
	mux.HandleFunc("/api/ping", func(w http.ResponseWriter, r *http.Request) {
		jsonOut(w, map[string]any{"host": "win", "outDir": outDir})
	})
	mux.HandleFunc("/api/open", func(w http.ResponseWriter, r *http.Request) {
		os.MkdirAll(outDir, 0755)
		p := uniquePath(r.URL.Query().Get("name"))
		f, err := os.Create(p)
		if err != nil {
			jsonOut(w, map[string]any{"error": err.Error()})
			return
		}
		mu.Lock()
		id := strconv.Itoa(nextID)
		nextID++
		files[id] = f
		paths[id] = p
		mu.Unlock()
		jsonOut(w, map[string]any{"id": id, "path": p})
	})
	mux.HandleFunc("/api/write", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		mu.Lock()
		f := files[q.Get("id")]
		mu.Unlock()
		if f == nil {
			http.Error(w, "no such file", 400)
			return
		}
		pos, _ := strconv.ParseInt(q.Get("pos"), 10, 64)
		data, err := io.ReadAll(r.Body)
		if err == nil {
			_, err = f.WriteAt(data, pos)
		}
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		w.Write([]byte("ok"))
	})
	mux.HandleFunc("/api/close", func(w http.ResponseWriter, r *http.Request) {
		id := r.URL.Query().Get("id")
		mu.Lock()
		f := files[id]
		delete(files, id)
		mu.Unlock()
		if f != nil {
			f.Close()
		}
		w.Write([]byte("ok"))
	})
	mux.HandleFunc("/api/reveal", func(w http.ResponseWriter, r *http.Request) {
		revealFolder(outDir)
		w.Write([]byte("ok"))
	})
	return mux
}

// startServer returns false if the port is already taken (app already running).
func startServer() bool {
	initOutDir()
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", Port))
	if err != nil {
		return false
	}
	go http.Serve(ln, newMux())
	return true
}
