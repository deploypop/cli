package main

import (
	"archive/zip"
	"bytes"
	"crypto/rand"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func fixture(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, content := range files {
		file := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}
func TestSingleHome(t *testing.T) {
	dir := fixture(t, map[string]string{"Home.HTML": `<script src="dist/vendor/app.js?v=1"></script><link rel="stylesheet" href="/css/app.css">`, "dist/vendor/app.js": "ok", "css/app.css": "body{background:url('../icon.png')}", "icon.png": "icon", ".env": "hidden", "README.md": "omit", "Thumbs.db": "omit", "node_modules/a/main.js": "omit"})
	s, err := scan(dir)
	if err != nil || len(s.Issues) != 0 || s.Digest != digest(s.Archive) {
		t.Fatal(s.Issues, err)
	}
	z, err := zip.NewReader(bytes.NewReader(s.Archive), int64(len(s.Archive)))
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, f := range z.File {
		got = append(got, f.Name)
	}
	if !slices.Equal(got, []string{"css/app.css", "dist/vendor/app.js", "icon.png", "index.html"}) {
		t.Fatal(got)
	}
	if _, err := os.Stat(filepath.Join(dir, "Home.HTML")); err != nil {
		t.Fatal(err)
	}
	again, err := scan(dir)
	if err != nil || again.Digest != s.Digest {
		t.Fatal("unstable snapshot")
	}
}
func TestReportTogether(t *testing.T) {
	dir := fixture(t, map[string]string{"one.html": `<img src="data/private.png">`, "two.html": `<script src="missing.js"></script>`, "a.js": `const token="example00000"`, "b.js": `const password="example11111"`, "data/private.png": "omit"})
	s, err := scan(dir)
	if err != nil || len(s.Issues) != 5 || s.Archive != nil || strings.Contains(strings.Join(s.Issues, " "), "example") {
		t.Fatal(err, s.Issues)
	}
}
func TestAmbiguousSource(t *testing.T) {
	for _, name := range []string{"package.json", "server.js", "go.mod", "nested/.deploypopignore", ".gitignore"} {
		dir := fixture(t, map[string]string{"index.html": "ok", name: "private"})
		s, err := scan(dir)
		if err != nil || len(s.Issues) == 0 || s.Archive != nil {
			t.Fatal(name, err)
		}
	}
}
func TestHardlink(t *testing.T) {
	dir := fixture(t, map[string]string{"index.html": "ok"})
	if err := os.Link(filepath.Join(dir, "index.html"), filepath.Join(dir, "copy.html")); err != nil {
		t.Skip(err)
	}
	if _, err := scan(dir); err == nil {
		t.Fatal("hard link accepted")
	}
}
func TestRealZipLimit(t *testing.T) {
	if testing.Short() {
		t.Skip("large file")
	}
	dir := fixture(t, map[string]string{"index.html": "ok"})
	b := make([]byte, maxZip+1)
	rand.Read(b)
	if err := os.WriteFile(filepath.Join(dir, "video.mp4"), b, 0600); err != nil {
		t.Fatal(err)
	}
	s, err := scan(dir)
	if err != nil || !strings.Contains(strings.Join(s.Issues, " "), "25 MiB") || s.Archive != nil {
		t.Fatal(s.Issues, err)
	}
}
