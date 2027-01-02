//go:build unix

package main

import (
	"os"
	"syscall"
)

func singleLink(_ *os.File, st os.FileInfo) bool {
	meta, ok := st.Sys().(*syscall.Stat_t)
	return ok && meta.Nlink == 1
}

func acquire(f *os.File) error { return syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) }
