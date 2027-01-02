// Command native is an isolated static publishing prototype.
package main

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/term"
)

func main() {
	if len(os.Args) == 2 && bridgeCommand(os.Args[1]) {
		return
	}
	args := os.Args[1:]
	if len(args) > 0 && args[0] == "--pinned" {
		args = args[1:]
	} else if standalone(args) {
		return
	}
	if len(args) == 1 && args[0] == "--version" {
		fmt.Println(version)
		return
	}
	in := bufio.NewReader(os.Stdin)
	ask := func(label string) (string, error) {
		fmt.Print(label + " > ")
		if label == "测试验证码" && term.IsTerminal(int(os.Stdin.Fd())) {
			b, err := term.ReadPassword(int(os.Stdin.Fd()))
			fmt.Println()
			return string(b), err
		}
		line, err := in.ReadString('\n')
		return strings.TrimSpace(line), err
	}
	if err := run(args, newClient(), ask); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func run(args []string, c *client, ask prompt) error {
	if !(len(args) == 2 && args[0] == "preview" || len(args) == 3 && args[2] == "--local" && (args[0] == "deploy" || args[0] == "status")) {
		return errors.New("preview DIR | deploy DIR --local | status DIR --local")
	}
	dir, err := filepath.Abs(args[1])
	if err != nil {
		return err
	}
	dir, err = filepath.EvalSymlinks(dir)
	if err != nil {
		return err
	}
	var s snapshot
	if args[0] != "status" {
		s, err = scan(dir)
		if err != nil {
			return err
		}
		for _, name := range s.Files {
			fmt.Printf("+ %q\n", name)
		}
		for _, name := range s.Skipped {
			fmt.Printf("· %q\n", name)
		}
		for _, issue := range s.Issues {
			fmt.Printf("! %q\n", issue)
		}
		if len(s.Issues) > 0 {
			return errors.New("预检未通过，未上传")
		}
		fmt.Printf("%d 个文件，展开 %d 字节，ZIP %d 字节，SHA-256 %s\n", len(s.Files), s.Bytes, len(s.Archive), s.Digest)
		if args[0] == "preview" {
			return nil
		}
	}
	me, err := c.login(ask)
	if err != nil {
		return err
	}
	defer func() {
		if c.call("DELETE", "auth/sessions/current", "", nil, nil) != nil {
			fmt.Fprintln(os.Stderr, "测试会话撤销未确认")
		}
	}()
	base, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	base = filepath.Join(base, "deploypop-native-lab")
	if err := os.MkdirAll(base, 0700); err != nil {
		return err
	}
	file := filepath.Join(base, digest([]byte(strings.Join([]string{localAPI, me.User, me.Workspace, dir}, "\x00")))+".json")
	lock, err := os.OpenFile(file+".lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := acquire(lock); err != nil {
		return errors.New("无法独占发布记录，请检查是否有任务正在执行")
	}
	r, err := load(file)
	if err != nil {
		return err
	}
	status := args[0] == "status"
	if status || r.Attempted && r.SHA == s.Digest {
		v, err := c.lookup(r)
		if err != nil {
			return err
		}
		fmt.Println("只查询原任务，未上传。")
		return c.follow(v, !status)
	}
	var limits limits
	if err := c.call("GET", "publish-capabilities", "", nil, &limits); err != nil {
		return err
	}
	if err := limits.check(s); err != nil {
		return err
	}
	target := "新建静态应用"
	if r.App != "" {
		target = "更新 " + r.App
	}
	answer, err := ask("仅限本机测试 API，" + target + "。请核对清单和敏感信息，输入 publish 确认上传并发布")
	if err != nil {
		return err
	}
	if answer != "publish" {
		fmt.Println("已取消，未上传。")
		return nil
	}
	check, err := scan(dir)
	if err != nil || check.Digest != s.Digest {
		return errors.New("确认期间目录变化，未上传")
	}
	v, err := c.submit(file, r, s)
	if err != nil {
		return err
	}
	return c.follow(v, true)
}
