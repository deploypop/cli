package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"os"
	"runtime"
	"strings"
	"testing"
)

func TestSignedUpgrade(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fixture uses /bin/sh")
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pk, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		t.Fatal(err)
	}
	key := pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pk})
	var raw, exe []byte
	publish := func(v string) {
		exe = []byte("#!/bin/sh\necho deploypop-native/1 " + v + " " + target() + "\n")
		m := manifest{"deploypop-native", v, 1, map[string]asset{assetName(): {digest(exe), len(exe)}}}
		b, _ := json.Marshal(m)
		raw, _ = json.Marshal(map[string]any{"payload": string(b), "signature": ed25519.Sign(priv, b)})
	}
	calls := 0
	u := updater{t.TempDir(), key, func(url string, size int) ([]byte, error) {
		calls++
		if url == releases+"latest/download/"+manifestName {
			return raw, nil
		}
		if !strings.HasPrefix(url, releases+"download/v") || !strings.HasSuffix(url, "/"+assetName()) {
			t.Fatal(url)
		}
		return exe, nil
	}}
	publish("0.7.1")
	if _, err := parseRelease(raw, publicPEM); err == nil {
		t.Fatal("wrong key accepted")
	}
	first, err := u.selectVersion("0.7.0", true, false)
	if first == "" || err != nil || calls != 2 {
		t.Fatal(err, calls)
	}
	publish("0.7.2")
	if p, e := u.selectVersion("0.7.0", true, false); p != first || e != nil || calls != 2 {
		t.Fatal("rate limit")
	}
	exe[0] ^= 1
	if p, e := u.selectVersion("0.7.0", true, true); p != first || e == nil {
		t.Fatal("corrupt executable")
	}
	publish("0.7.2")
	next, err := u.selectVersion("0.7.0", true, true)
	if err != nil || next == first || next == "" {
		t.Fatal(err)
	}
	publish("0.7.1")
	if p, _ := u.selectVersion("0.7.0", true, true); p != next {
		t.Fatal("downgrade")
	}
	raw[10] ^= 1
	if p, e := u.selectVersion("0.7.0", true, true); p != next || e == nil {
		t.Fatal("corrupt manifest")
	}
	if err = os.WriteFile(next, []byte("tampered"), 0700); err != nil {
		t.Fatal(err)
	}
	if p, _ := u.selectVersion("0.7.0", false, false); p != first {
		t.Fatal("no safe fallback")
	}
}

func TestBridge(t *testing.T) {
	for _, mode := range []string{"lost", "received", "mismatch", "bad-zip", "bad-host", "wrong-app", "unconfirmed", "legacy", "missing", "expired"} {
		t.Run(mode, func(t *testing.T) {
			input := []byte("approved bytes")
			a := approved{"https://api.deploypop.com", "fixture", appID, releaseID, digest(input), len(input), mode == "legacy" || mode == "expired"}
			if mode == "bad-zip" {
				a.SHA = digest(nil)
			}
			if mode == "bad-host" {
				a.Origin = "https://invalid.example"
			}
			header, _ := json.Marshal(a)
			v := release{App: appID, ID: releaseID, SHA: a.SHA, Runtime: "static", Status: "waiting_upload"}
			if mode == "mismatch" {
				v.SHA = digest(nil)
			}
			if mode == "wrong-app" {
				v.App = releaseID
			}
			if mode == "received" {
				v.Received = "yes"
				v.Status = "queued"
			}
			if mode == "legacy" || mode == "missing" {
				v.Status = "queued"
			}
			if mode == "expired" {
				v.Status = "expired"
			}
			calls, puts := 0, 0
			c := newClient()
			c.http.Transport = transport(func(r *http.Request) (*http.Response, error) {
				calls++
				if r.URL.Host != "api.deploypop.com" || r.Header.Get("Authorization") != "Bearer fixture" {
					t.Fatal("destination")
				}
				if r.Method == "PUT" {
					puts++
					b, _ := io.ReadAll(r.Body)
					if !bytes.Equal(input, b) {
						t.Fatal("unexpected archive")
					}
					if mode == "lost" {
						v.Received = "yes"
						v.Status = "queued"
					}
					return nil, io.ErrUnexpectedEOF
				}
				return ok(v)
			})
			var out bytes.Buffer
			err := bridge(io.MultiReader(bytes.NewReader(append(header, '\n')), bytes.NewReader(input)), &out, c)
			if (err == nil) != (mode == "lost" || mode == "received" || mode == "legacy") {
				t.Fatal(err)
			}
			if (mode == "bad-host" || mode == "bad-zip") && calls != 0 {
				t.Fatal("contacted API")
			}
			if (mode == "lost" || mode == "unconfirmed") && puts != 1 || mode != "lost" && mode != "unconfirmed" && puts != 0 {
				t.Fatal("wrong upload count", puts)
			}
			if strings.Contains(out.String(), "fixture") {
				t.Fatal("leaked token")
			}
		})
	}
}
