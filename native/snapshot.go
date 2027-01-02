package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/net/html"
	"golang.org/x/text/unicode/norm"
)

const (
	maxFiles = 10000
	maxBytes = 150 << 20
	maxZip   = 25 << 20
)

type snapshot struct {
	Files, Skipped, Issues []string
	Bytes                  int
	Digest                 string
	Archive                []byte
}

func digest(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }

var allowed = regexp.MustCompile(`(?i)\.(html?|css|js|mjs|json|wasm|svg|webp|avif|png|jpeg|jpg|gif|ico|woff2?|ttf|otf|mp4|webm|mp3|wav|ogg|webmanifest|xml|txt)$`)
var protected = regexp.MustCompile(`(?i)^(?:credentials?.*|secrets?[._-].*|service[-_]?account.*|token\.json|passwords?\.txt|auth\.json|__proto__|readme(?:\..*)?|thumbs\.db|desktop\.ini|package-lock\.json)$`)
var risk = regexp.MustCompile(`(?i)-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-)[\w-]{20,}|\b(?:AKIA|ASIA|AKID)[a-z0-9]{16,}|\bBearer\s+[\w.~+-]{20,}|(?:password|passwd|api[_-]?key|client[_-]?secret|access[_-]?token|secret[_-]?key|\bsecret|\btoken)["']?\s*[:=]\s*["']?[a-z0-9+_./=-]{8,}|(?:https?|postgres(?:ql)?|mysql|mongodb|redis)://[^\s/:@]+:[^\s/@]+@`)
var cssURL = regexp.MustCompile(`(?i)url\(\s*["']?([^"')\s]+)`)

func scan(dir string) (snapshot, error) {
	var s snapshot
	root, err := os.OpenRoot(dir)
	if err != nil {
		return s, err
	}
	defer root.Close()
	data := map[string][]byte{}
	keys := map[string]string{}
	visited := 0
	err = fs.WalkDir(root.FS(), ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if name == "." {
			return nil
		}
		visited++
		if visited > 20000 {
			return fmt.Errorf("目录项超过 20000，请选择更小的静态目录")
		}
		base := strings.ToLower(d.Name())
		skip := func() error {
			s.Skipped = append(s.Skipped, name)
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if base == ".gitignore" || base == ".deploypopignore" {
			s.Issues = append(s.Issues, name+" 含忽略规则，试验版请改选独立成品目录")
			return skip()
		}
		if base == "package.json" || base == "go.mod" || base == "dockerfile" || base == "server.js" || base == "server.mjs" {
			s.Issues = append(s.Issues, name+" 可能需要构建或后端，请选择纯静态成品目录")
			return skip()
		}
		if strings.HasPrefix(base, ".") || protected.MatchString(base) || slices.Contains([]string{"node_modules", "uploads", "storage", "data", "coverage", "__macosx"}, base) {
			return skip()
		}
		if !utf8.ValidString(name) || strings.IndexFunc(name, unicode.IsControl) >= 0 || strings.ContainsAny(name, `\:`) || strings.Count(name, "/") > 32 || len(name) > 65535 {
			s.Issues = append(s.Issues, "存在不支持的路径或目录层级")
			return skip()
		}
		if d.Type()&fs.ModeSymlink != 0 {
			return skip()
		}
		key := strings.ToLower(norm.NFC.String(name))
		if other, ok := keys[key]; ok {
			s.Issues = append(s.Issues, other+" 与 "+name+" 路径冲突")
			return skip()
		}
		keys[key] = name
		if d.IsDir() {
			return nil
		}
		if !allowed.MatchString(name) || !d.Type().IsRegular() {
			return skip()
		}
		if len(data) >= maxFiles {
			return fmt.Errorf("超过 %d 个文件", maxFiles)
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if info.Size() > int64(maxBytes-s.Bytes) {
			return fmt.Errorf("展开后超过 150 MiB")
		}
		f, err := root.Open(name)
		if err != nil {
			return err
		}
		defer f.Close()
		st, err := f.Stat()
		if err != nil || !st.Mode().IsRegular() || !os.SameFile(info, st) || !singleLink(f, st) {
			return fmt.Errorf("文件变化或存在硬链接 %q", name)
		}
		b, err := io.ReadAll(io.LimitReader(f, info.Size()+1))
		if err != nil || int64(len(b)) != info.Size() {
			return fmt.Errorf("读取期间文件变化 %q", name)
		}
		if bytes.HasPrefix(b, []byte("SQLite format 3\x00")) || risk.Match(b) {
			s.Issues = append(s.Issues, name+" 疑似包含凭据或本地数据")
		}
		s.Bytes += len(b)
		data[name] = b
		return nil
	})
	if err != nil {
		return s, err
	}
	var homes []string
	for name := range data {
		if path.Dir(name) == "." && isHTML(name) {
			homes = append(homes, name)
		}
	}
	if _, ok := data["index.html"]; !ok {
		if len(homes) != 1 {
			s.Issues = append(s.Issues, "请在根目录放一个首页，多个页面时需指定 index.html")
		} else if old, exists := keys["index.html"]; exists && old != homes[0] {
			s.Issues = append(s.Issues, "首页路径冲突")
		} else {
			s.Skipped = append(s.Skipped, homes[0]+" → index.html（只改压缩包）")
			data["index.html"] = data[homes[0]]
			delete(data, homes[0])
		}
	}
	for name := range data {
		s.Files = append(s.Files, name)
	}
	slices.Sort(s.Files)
	for _, name := range s.Files {
		for _, ref := range references(name, data[name]) {
			u, e := url.Parse(ref)
			if e != nil || u.IsAbs() || u.Host != "" || u.Path == "" {
				continue
			}
			target := strings.TrimPrefix(path.Clean("/"+path.Dir(name)+"/"+u.Path), "/")
			if strings.HasPrefix(u.Path, "/") {
				target = strings.TrimPrefix(path.Clean(u.Path), "/")
			}
			if _, ok := data[target]; !ok {
				s.Issues = append(s.Issues, fmt.Sprintf("%s 引用缺失或被排除的资源 %s", name, target))
			}
		}
	}
	if len(s.Issues) > 0 {
		return s, nil
	}
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	for _, name := range s.Files {
		w, err := z.Create(name)
		if err != nil {
			return s, err
		}
		if _, err = w.Write(data[name]); err != nil {
			return s, err
		}
	}
	if err := z.Close(); err != nil {
		return s, err
	}
	if buf.Len() > maxZip {
		s.Issues = append(s.Issues, fmt.Sprintf("实际 ZIP %d 字节，超过 25 MiB", buf.Len()))
		return s, nil
	}
	s.Archive = buf.Bytes()
	s.Digest = digest(s.Archive)
	return s, nil
}

func isHTML(name string) bool {
	ext := strings.ToLower(path.Ext(name))
	return ext == ".htm" || ext == ".html"
}
func references(name string, b []byte) []string {
	var refs []string
	if strings.EqualFold(path.Ext(name), ".css") {
		for _, m := range cssURL.FindAllSubmatch(b, -1) {
			refs = append(refs, string(m[1]))
		}
	}
	if isHTML(name) {
		z := html.NewTokenizer(bytes.NewReader(b))
		for {
			switch z.Next() {
			case html.ErrorToken:
				return refs
			case html.StartTagToken, html.SelfClosingTagToken:
				t := z.Token()
				for _, a := range t.Attr {
					if a.Key == "src" || a.Key == "poster" || t.Data == "link" && a.Key == "href" {
						refs = append(refs, strings.TrimSpace(a.Val))
					}
				}
			}
		}
	}
	return refs
}
