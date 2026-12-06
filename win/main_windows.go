//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"

	webview2 "github.com/jchv/go-webview2"
)

func revealFolder(p string) { exec.Command("explorer.exe", p).Start() }

func openBrowser(url string) {
	cmd := exec.Command("cmd", "/c", "start", "", url)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	cmd.Start()
}

func main() {
	if p := syscall.NewLazyDLL("user32.dll").NewProc("SetProcessDpiAwarenessContext"); p.Find() == nil {
		p.Call(^uintptr(3)) // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 (-4)
	}
	url := fmt.Sprintf("http://127.0.0.1:%d/", Port)
	first := startServer()
	appData, _ := os.UserConfigDir()
	dataDir := filepath.Join(appData, "ReelCutter", "WebView2")
	os.MkdirAll(dataDir, 0755)
	w := webview2.NewWithOptions(webview2.WebViewOptions{
		Debug:     false,
		AutoFocus: true,
		DataPath:  dataDir,
		WindowOptions: webview2.WindowOptions{
			Title:  "ReelCutter - قص الريلز",
			Width:  1400,
			Height: 880,
			Center: true,
		},
	})
	if w == nil {
		// WebView2 runtime missing: fall back to the default browser (Edge)
		if first {
			openBrowser(url)
			select {}
		}
		openBrowser(url)
		return
	}
	defer w.Destroy()
	w.SetSize(1400, 880, webview2.HintNone)
	w.Navigate(url)
	w.Run()
	os.Exit(0)
}
