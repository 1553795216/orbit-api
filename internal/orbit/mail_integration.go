//go:build orbitmailtest

package orbit

// File delivery is compiled exclusively into the isolated integration harness.
import (
	"context"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
)

type fileBox string

func (p fileBox) send(_ context.Context, m message) error {
	f, e := os.CreateTemp(string(p), "message-*")
	if e != nil {
		return e
	}
	defer f.Close()
	if _, e = f.WriteString(asJSON(m)); e != nil {
		return e
	}
	return os.Rename(f.Name(), filepath.Join(string(p), filepath.Base(f.Name())+".json"))
}
func init() {
	configureEmail = func() (*emailService, error) {
		dir := os.Getenv("ORBIT_TEST_MAIL")
		if dir == "" || os.Getenv("DEEPSEEK_API_KEY") != "test-only" {
			return nil, errors.New("仅供隔离验证使用")
		}
		key := make([]byte, 32)
		rand.Read(key)
		return &emailService{key: key, testMailbox: true, sender: fileBox(dir), notices: true, info: Object{"provider": "本机测试信箱", "from": "test@example.org", "region": "本地"}}, nil
	}
}
