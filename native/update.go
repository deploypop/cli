package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/x509"
	_ "embed"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

//go:embed native.pub
var publicPEM []byte

const releases = "https://github.com/deploypop/cli/releases/"
const manifestName = "deploypop-native.json"
const maxNative = 48 << 20

var validVersion = regexp.MustCompile(`^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$`)
var errUpdate = errors.New("无法确认更新包来源或兼容性")

type asset struct {
	SHA  string `json:"sha256"`
	Size int
}
type manifest struct {
	Name, Version string
	Protocol      int
	Assets        map[string]asset
}

func assetName() string {
	name := "deploypop-" + target()
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	return name
}

func parseRelease(raw, key []byte) (manifest, error) {
	var envelope struct {
		Payload   string
		Signature []byte
	}
	var m manifest
	block, _ := pem.Decode(key)
	if block == nil || len(raw) > 32768 || json.Unmarshal(raw, &envelope) != nil {
		return m, errUpdate
	}
	k, err := x509.ParsePKIXPublicKey(block.Bytes)
	pub, ok := k.(ed25519.PublicKey)
	payload := []byte(envelope.Payload)
	if err != nil || !ok || !ed25519.Verify(pub, payload, envelope.Signature) ||
		json.Unmarshal(payload, &m) != nil || m.Name != "deploypop-native" || m.Protocol != 1 || !validVersion.MatchString(m.Version) {
		return m, errUpdate
	}
	a := m.Assets[assetName()]
	if !regexp.MustCompile(`^[0-9a-f]{64}$`).MatchString(a.SHA) || a.Size < 1 || a.Size > maxNative {
		return m, errUpdate
	}
	return m, nil
}
func newer(a, b string) bool {
	if !validVersion.MatchString(a) || !validVersion.MatchString(b) {
		return false
	}
	old := strings.Split(b, ".")
	for i, s := range strings.Split(a, ".") {
		x, _ := strconv.Atoi(s)
		y, _ := strconv.Atoi(old[i])
		if x != y {
			return x > y
		}
	}
	return false
}

func releaseBytes(url string, max int) ([]byte, error) {
	client := &http.Client{Timeout: 30 * time.Second, Transport: &http.Transport{DisableKeepAlives: true},
		CheckRedirect: func(r *http.Request, prior []*http.Request) error {
			if len(prior) >= 5 || r.URL.Scheme != "https" || r.URL.User != nil {
				return errUpdate
			}
			switch r.URL.Host {
			case "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com":
				return nil
			}
			return errUpdate
		}}
	if max <= 32768 {
		client.Timeout = 5 * time.Second
	}
	resp, err := client.Get(url)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 || resp.ContentLength > int64(max) {
		return nil, errUpdate
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, int64(max)+1))
	if err != nil || len(b) > max {
		return nil, errUpdate
	}
	return b, nil
}

type updater struct {
	dir string
	key []byte
	get func(string, int) ([]byte, error)
}

func atomicFile(name string, b []byte, mode os.FileMode) error {
	f, err := os.CreateTemp(filepath.Dir(name), "stage-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	if err == nil {
		err = f.Chmod(mode)
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), name)
}
func localBytes(name string, limit int) ([]byte, error) {
	st, err := os.Lstat(name)
	if err != nil || !st.Mode().IsRegular() || st.Size() > int64(limit) {
		return nil, errUpdate
	}
	return os.ReadFile(name)
}
func probeBinary(name, v string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, "--bridge-version")
	cmd.Dir = filepath.Dir(name)
	b, err := cmd.Output()
	return err == nil && strings.TrimSpace(string(b)) == "deploypop-native/1 "+v+" "+target()
}
func (u updater) binary(m manifest) string {
	return filepath.Join(u.dir, m.Assets[assetName()].SHA+"-"+assetName())
}
func (u updater) verified(m manifest) bool {
	a := m.Assets[assetName()]
	name := u.binary(m)
	b, err := localBytes(name, a.Size)
	return err == nil && len(b) == a.Size && digest(b) == a.SHA && probeBinary(name, m.Version)
}
func (u updater) selectVersion(base string, check, force bool) (string, error) {
	if !validVersion.MatchString(base) {
		return "", errUpdate
	}
	if err := os.MkdirAll(u.dir, 0700); err != nil {
		return "", err
	}
	st, err := os.Lstat(u.dir)
	if err != nil || !st.IsDir() || (runtime.GOOS != "windows" && st.Mode().Perm()&0022 != 0) {
		return "", errUpdate
	}
	lock, err := os.OpenFile(filepath.Join(u.dir, "update.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return "", err
	}
	defer lock.Close()
	if acquire(lock) != nil {
		return "", errUpdate
	}
	current := filepath.Join(u.dir, "current")
	previous := filepath.Join(u.dir, "previous")
	floor := base
	var chosen string
	var prior []byte
	for _, slot := range []string{current, previous} {
		raw, e := localBytes(slot, 32768)
		if e != nil {
			continue
		}
		m, e := parseRelease(raw, u.key)
		if e != nil {
			continue
		}
		if newer(m.Version, floor) {
			floor = m.Version
		}
		if chosen == "" && newer(m.Version, base) && u.verified(m) {
			chosen = u.binary(m)
			prior = raw
		}
	}
	stamp := filepath.Join(u.dir, "checked")
	if !check {
		return chosen, nil
	}
	if st, e := os.Stat(stamp); !force && e == nil && time.Since(st.ModTime()) >= 0 && time.Since(st.ModTime()) < 24*time.Hour {
		return chosen, nil
	}
	if err := atomicFile(stamp, nil, 0600); err != nil {
		return chosen, err
	}
	raw, err := u.get(releases+"latest/download/"+manifestName, 32768)
	if err != nil {
		return chosen, err
	}
	m, err := parseRelease(raw, u.key)
	if err != nil {
		return chosen, err
	}
	if !newer(m.Version, floor) {
		if m.Version != floor || !newer(floor, base) {
			return chosen, nil
		}
		old, _ := localBytes(current, 32768)
		if !bytes.Equal(old, raw) || u.verified(m) {
			return chosen, nil
		}
	}
	a := m.Assets[assetName()]
	b, err := u.get(releases+"download/v"+m.Version+"/"+assetName(), a.Size)
	if err != nil || len(b) != a.Size || digest(b) != a.SHA {
		return chosen, errUpdate
	}
	name := u.binary(m)
	if err := atomicFile(name, b, 0700); err != nil {
		return chosen, err
	}
	if !u.verified(m) {
		return chosen, errUpdate
	}
	if prior != nil {
		if err := atomicFile(previous, prior, 0600); err != nil {
			return chosen, err
		}
	}
	if err := atomicFile(current, raw, 0600); err != nil {
		return chosen, err
	}
	return name, nil
}

// An installed, signed executable stays in place as the bootstrap. The child
// runs at most once. Never replay a command after starting another version.
func standalone(args []string) bool {
	if len(args) == 0 || version == "dev" {
		return false
	}
	manual := len(args) == 1 && args[0] == "update"
	if !manual && args[0] != "preview" && args[0] != "deploy" && args[0] != "status" && args[0] != "--version" {
		return false
	}
	root, err := os.UserCacheDir()
	if err != nil {
		return false
	}
	u := updater{filepath.Join(root, "deploypop-standalone-"+target()), publicPEM, releaseBytes}
	auto := args[0] == "deploy" && os.Getenv("DEPLOYPOP_NATIVE_AUTO_UPDATE") != "0"
	if !manual && !auto {
		if _, err := os.Stat(filepath.Join(u.dir, "current")); err != nil {
			return false
		}
	}
	bin, err := u.selectVersion(version, manual || auto, manual)
	if manual {
		if err != nil {
			fmt.Fprintln(os.Stderr, "更新未完成，保留原版。")
			os.Exit(1)
		}
		if bin == "" {
			fmt.Println("没有更新的兼容版本。")
		} else {
			fmt.Println("已核验并缓存新版。")
		}
		return true
	}
	if bin == "" {
		return false
	}
	cmd := exec.Command(bin, append([]string{"--pinned"}, args...)...)
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		fmt.Fprintln(os.Stderr, "新版操作中断，请查询原任务。")
		os.Exit(1)
	}
	return true
}
