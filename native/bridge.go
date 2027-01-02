package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"runtime"
	"time"
)

// Set only by a release build. The npm host negotiates the bridge separately
// from the terminal interface and pins this process for the current upload.
var version = "dev"

const hostedAPI = "https://api.deploypop.com/v1/"

func target() string {
	system := runtime.GOOS
	if system == "windows" {
		system = "win32"
	}
	cpu := runtime.GOARCH
	if cpu == "amd64" {
		cpu = "x64"
	}
	return system + "-" + cpu
}

func bridgeCommand(arg string) bool {
	switch arg {
	case "--bridge-version":
		fmt.Println("deploypop-native/1", version, target())
	case "--bridge-upload":
		if bridge(os.Stdin, os.Stdout, newClient()) != nil {
			os.Exit(1)
		}
	default:
		return false
	}
	return true
}

type approved struct {
	Origin, Token, App, ID, SHA string
	Size                        int
	Legacy                      bool
}

func bridge(input io.Reader, output io.Writer, c *client) error {
	invalid := errors.New("invalid approved release")
	in := bufio.NewReaderSize(input, 8192)
	header, err := in.ReadSlice('\n')
	var a approved
	if err != nil || json.Unmarshal(header, &a) != nil ||
		(a.Origin+"/v1/" != localAPI && a.Origin+"/v1/" != hostedAPI) ||
		a.Token == "" || !uuid.MatchString(a.App) || !uuid.MatchString(a.ID) ||
		a.Size <= 0 || a.Size > maxZip {
		return invalid
	}
	archive, err := io.ReadAll(io.LimitReader(in, int64(a.Size)+1))
	if err != nil || len(archive) != a.Size || digest(archive) != a.SHA {
		return invalid
	}
	c.base = a.Origin + "/v1/"
	c.token = a.Token
	// Check the server, not just the parent process. A retry may already have
	// reached the original release. The server owns tenant and app membership.
	path := "releases/" + a.ID
	read := func(method, route string, body any) (json.RawMessage, release, error) {
		var raw json.RawMessage
		var v release
		if err := c.call(method, route, "", body, &raw); err != nil {
			return nil, v, err
		}
		if json.Unmarshal(raw, &v) != nil || v.SHA != a.SHA || v.ID != a.ID || v.App != a.App || v.Runtime != "static" {
			return nil, v, invalid
		}
		return raw, v, nil
	}
	raw, v, err := read("GET", path, nil)
	if err != nil {
		return err
	}
	if v.Status == "waiting_upload" && v.Received == "" {
		c.http.Timeout = 310 * time.Second
		raw, v, err = read("PUT", path+"/source", archive)
		c.http.Timeout = 15 * time.Second
		if err != nil {
			raw, v, err = read("GET", path, nil)
		}
	}
	// The pilot can also use the hosted API before timestamp support.
	// Only an exact, authenticated post-upload state counts as a receipt.
	accepted := false
	if a.Legacy && c.base == hostedAPI {
		switch v.Status {
		case "queued", "building", "built", "deploying", "verifying", "verified":
			accepted = true
		}
	}
	if err != nil || v.Status == "waiting_upload" || v.Status == "uploading" || (v.Received == "" && !accepted) {
		return invalid
	}
	return json.NewEncoder(output).Encode(raw)
}
