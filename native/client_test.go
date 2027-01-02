package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type transport func(*http.Request) (*http.Response, error)

func (f transport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func ok(data any) (*http.Response, error) {
	b, err := json.Marshal(data)
	return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(b))}, err
}

const appID = "11111111-1111-4111-8111-111111111111"
const releaseID = "22222222-2222-4222-8222-222222222222"

func TestOnlyQueryAfterLostPut(t *testing.T) {
	c := newClient()
	file := filepath.Join(t.TempDir(), "state")
	r, err := load(file)
	if err != nil {
		t.Fatal(err)
	}
	s := snapshot{Archive: []byte("frozen"), Digest: digest([]byte("frozen"))}
	v := release{ID: releaseID, App: appID, SHA: s.Digest, Status: "waiting_upload", Runtime: "static"}
	var puts, gets int
	c.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
		switch req.Method + " " + req.URL.Path {
		case "POST /v1/apps":
			if req.Header.Get("Idempotency-Key") != r.Create {
				t.Fatal("wrong key")
			}
			return ok(map[string]string{"app_id": appID})
		case "POST /v1/apps/" + appID + "/releases":
			return ok(v)
		case "PUT /v1/releases/" + releaseID + "/source":
			puts++
			state, e := load(file)
			if e != nil || state.Release != releaseID || !state.Attempted {
				t.Fatal("not durable before PUT")
			}
			b, _ := io.ReadAll(req.Body)
			if !bytes.Equal(b, s.Archive) {
				t.Fatal("snapshot changed")
			}
			return nil, errors.New("lost response")
		case "GET /v1/releases/" + releaseID:
			gets++
			if gets == 1 {
				return nil, errors.New("offline")
			}
			return ok(v)
		default:
			t.Fatal("unexpected request")
		}
		return nil, nil
	})
	if _, err = c.submit(file, r, s); err == nil {
		t.Fatal("lost response should not report success")
	}
	r, err = load(file)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := c.submit(file, r, s); err != nil || got.Status != "waiting_upload" {
		t.Fatal(err)
	}
	v.Status = "queued"
	v.Received = "received"
	if got, err := c.submit(file, r, s); err != nil || got.Status != "queued" {
		t.Fatal(err)
	}
	v.App = releaseID
	if _, err := c.lookup(r); err == nil {
		t.Fatal("wrong application accepted")
	}
	if puts != 1 || gets != 4 {
		t.Fatal(puts, gets)
	}
}

func TestPreUploadStops(t *testing.T) {
	for _, mode := range []string{"preview", "cancel", "change", "limit"} {
		t.Run(mode, func(t *testing.T) {
			home := t.TempDir()
			for _, k := range []string{"XDG_CONFIG_HOME", "HOME", "AppData"} {
				t.Setenv(k, home)
			}
			dir := fixture(t, map[string]string{"Home.HTML": "demo"})
			c := newClient()
			c.http.Transport = transport(func(req *http.Request) (*http.Response, error) {
				if mode == "preview" {
					t.Fatal("network during preview")
				}
				switch req.URL.Path {
				case "/v1/auth/challenges":
					return ok(map[string]string{"challenge_id": releaseID})
				case "/v1/auth/sessions":
					return ok(identity{User: releaseID, Workspace: appID, Token: "test"})
				case "/v1/auth/sessions/current":
					return ok(nil)
				case "/v1/publish-capabilities":
					l := limits{1, 10, 2048, 1024, map[string]string{"static": "rev"}, []string{"zip"}, true, true}
					if mode == "limit" {
						l.Zip = 1
					}
					return ok(l)
				default:
					t.Fatal("unexpected mutation")
				}
				return nil, nil
			})
			args := []string{"deploy", dir, "--local"}
			if mode == "preview" {
				args = []string{"preview", dir}
			}
			err := run(args, c, func(q string) (string, error) {
				if strings.Contains(q, "publish") {
					if mode == "limit" {
						t.Fatal("asked to publish oversized input")
					}
					if mode == "change" {
						return "publish", os.WriteFile(filepath.Join(dir, "Home.HTML"), []byte("changed"), 0600)
					}
				}
				return "no", nil
			})
			if (err != nil) != (mode == "change" || mode == "limit") {
				t.Fatal(err)
			}
		})
	}
}
func TestVersionMismatch(t *testing.T) {
	v := release{ID: releaseID, App: appID, Status: "verified", Received: "yes", Verified: appID, URL: "https://" + appID + ".apps.deploypop.com", Image: "image"}
	if newClient().follow(v, false) == nil {
		t.Fatal("old version accepted")
	}
}
