package main

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"time"
)

// The prototype only targets a local test API. No ambient proxies, redirects,
// background login, persisted tokens or automatic retry of a request body.
const localAPI = "http://127.0.0.1:8080/v1/"

type client struct {
	base  string
	http  *http.Client
	token string
}

func newClient() *client {
	return &client{base: localAPI, http: &http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 40 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}
func (c *client) call(method, route, key string, body, out any) error {
	var b []byte
	mime := "application/json"
	if body != nil {
		if archive, ok := body.([]byte); ok {
			b = archive
			mime = "application/zip"
		} else {
			var err error
			b, err = json.Marshal(body)
			if err != nil {
				return err
			}
		}
	}
	req, err := http.NewRequest(method, c.base+route, bytes.NewReader(b))
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", mime)
	}
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return errors.New("本地 API 连接中断")
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("本地 API 返回 HTTP %d", resp.StatusCode)
	}
	if out == nil {
		return nil
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(out)
}

var uuid = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

type identity struct {
	User      string `json:"user_id"`
	Workspace string `json:"workspace_id"`
	Token     string `json:"token"`
}
type prompt func(string) (string, error)

func (c *client) login(ask prompt) (identity, error) {
	var me identity
	email, err := ask("隔离测试邮箱")
	if err != nil {
		return me, err
	}
	secret := make([]byte, 32)
	rand.Read(secret)
	var ch struct {
		ID string `json:"challenge_id"`
	}
	err = c.call("POST", "auth/challenges", "", map[string]string{"email": email, "request_hash": digest(secret)}, &ch)
	if err != nil {
		return me, err
	}
	if !uuid.MatchString(ch.ID) {
		return me, errors.New("无效登录请求")
	}
	code, err := ask("测试验证码")
	if err != nil {
		return me, err
	}
	err = c.call("POST", "auth/sessions", "", map[string]string{"challenge_id": ch.ID, "proof": hex.EncodeToString(secret), "code": code, "device_name": "go-static-test"}, &me)
	if err != nil {
		return me, err
	}
	if !uuid.MatchString(me.User) || !uuid.MatchString(me.Workspace) || me.Token == "" {
		return me, errors.New("登录响应不完整")
	}
	c.token = me.Token
	return me, nil
}

type limits struct {
	Version    int               `json:"rules_version"`
	Files      int               `json:"max_files"`
	Bytes      int               `json:"max_expanded_bytes"`
	Zip        int               `json:"max_zip_bytes"`
	Plugins    map[string]string `json:"plugins"`
	Transports []string          `json:"transports"`
	Builder    bool              `json:"build_enabled"`
	Publisher  bool              `json:"publisher_enabled"`
}

func (l limits) check(s snapshot) error {
	if l.Version != 1 || !l.Builder || !l.Publisher || l.Plugins["static"] == "" || !slices.Contains(l.Transports, "zip") {
		return errors.New("服务端暂不支持本次静态发布")
	}
	if len(s.Files) > l.Files || s.Bytes > l.Bytes || len(s.Archive) > l.Zip {
		return errors.New("文件数量或大小超过该服务上限，未上传")
	}
	return nil
}

type release struct {
	ID       string `json:"release_id"`
	App      string `json:"app_id"`
	SHA      string `json:"source_sha256"`
	Received string `json:"source_received_at"`
	Verified string `json:"verified_release_id"`
	Image    string `json:"image_digest"`
	URL      string `json:"url"`
	Status   string `json:"status"`
	Runtime  string `json:"runtime"`
	Ordinal  int    `json:"ordinal"`
}

type record struct {
	Create, App, Register, SHA, Release string
	Attempted                           bool
}

func load(file string) (record, error) {
	var r record
	raw, err := os.ReadFile(file)
	if os.IsNotExist(err) {
		return record{Create: rand.Text()}, nil
	}
	if err != nil {
		return r, err
	}
	if json.Unmarshal(raw, &r) != nil || r.Create == "" || r.App != "" && !uuid.MatchString(r.App) || r.Release != "" && (!uuid.MatchString(r.Release) || r.App == "") || r.Attempted && r.Release == "" {
		return r, errors.New("发布记录损坏，请核对原任务")
	}
	return r, nil
}
func (r record) save(file string) error {
	f, err := os.CreateTemp(filepath.Dir(file), "pending-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(r)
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
	return os.Rename(f.Name(), file)
}
func (r record) matches(v release) bool {
	return uuid.MatchString(v.ID) && v.App == r.App && v.SHA == r.SHA && v.Runtime == "static" && (r.Release == "" || r.Release == v.ID)
}
func (c *client) lookup(r record) (release, error) {
	var v release
	if !uuid.MatchString(r.Release) {
		return v, errors.New("尚无可查询的发布编号")
	}
	if err := c.call("GET", "releases/"+r.Release, "", nil, &v); err != nil {
		return v, err
	}
	if !r.matches(v) {
		return v, errors.New("原任务与发布目标不符")
	}
	return v, nil
}

func (c *client) submit(file string, r record, s snapshot) (release, error) {
	var v release
	if r.SHA == s.Digest && r.Release != "" && r.Attempted {
		return c.lookup(r)
	}
	if r.SHA != s.Digest {
		if r.SHA != "" {
			old, err := c.lookup(r)
			if err != nil {
				return v, err
			}
			if !slices.Contains([]string{"verified", "failed", "expired", "cancelled"}, old.Status) {
				return v, errors.New("原任务尚未结束，未替换")
			}
		}
		r.Register = rand.Text()
		r.SHA = s.Digest
		r.Release = ""
		r.Attempted = false
	}
	if err := r.save(file); err != nil {
		return v, err
	}
	if r.App == "" {
		var a struct {
			ID string `json:"app_id"`
		}
		if err := c.call("POST", "apps", r.Create, map[string]string{"name": "Static preview", "runtime": "static"}, &a); err != nil {
			return v, err
		}
		if !uuid.MatchString(a.ID) {
			return v, errors.New("应用编号无效")
		}
		r.App = a.ID
		if err := r.save(file); err != nil {
			return v, err
		}
	}
	err := c.call("POST", "apps/"+r.App+"/releases", r.Register, map[string]any{"runtime": "static", "source_sha256": r.SHA, "size_bytes": len(s.Archive)}, &v)
	if err != nil {
		return v, err
	}
	if !r.matches(v) {
		return v, errors.New("登记信息不符，停止上传")
	}
	r.Release = v.ID
	// Once a PUT may have left this process, even a crash must lead to GET only.
	r.Attempted = true
	if err := r.save(file); err != nil {
		return v, err
	}
	if v.Status != "waiting_upload" || v.Received != "" {
		return c.lookup(r)
	}
	var receipt release
	err = c.call("PUT", "releases/"+v.ID+"/source", "", s.Archive, &receipt)
	if err != nil || !r.matches(receipt) || receipt.Received == "" {
		return c.lookup(r)
	}
	return receipt, nil
}

func (c *client) follow(v release, wait bool) error {
	deadline := time.Now().Add(3 * time.Minute)
	last := ""
	for {
		if last != v.Status {
			fmt.Printf("v%d · %q\n", v.Ordinal, v.Status)
			last = v.Status
		}
		switch v.Status {
		case "verified":
			if v.Verified != v.ID || v.Image == "" || v.URL != "https://"+v.App+".apps.deploypop.com" || v.Received == "" {
				return errors.New("当前版本或入口未核实")
			}
			fmt.Println("隔离服务端验收通过，仍需核对访客页面。")
			return nil
		case "queued", "building", "built", "deploying", "verifying", "uploading":
			if !wait {
				return nil
			}
		case "waiting_upload":
			return errors.New("收件未确认，只查询原任务，不重传")
		default:
			return errors.New("任务已停止或状态未知，请核对原版本")
		}
		if time.Now().After(deadline) {
			return errors.New("等待超时，请用 status 查原版本")
		}
		time.Sleep(time.Second)
		next, err := c.lookup(record{Release: v.ID, App: v.App, SHA: v.SHA})
		if err != nil {
			return err
		}
		v = next
	}
}
