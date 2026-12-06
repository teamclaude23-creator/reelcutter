//go:build !windows

package main

import (
	"fmt"
	"os/exec"
)

func revealFolder(p string) { exec.Command("xdg-open", p).Start() }

func main() {
	if !startServer() {
		fmt.Println("port busy")
		return
	}
	fmt.Printf("ReelCutter running on http://127.0.0.1:%d  out=%s\n", Port, outDir)
	select {}
}
