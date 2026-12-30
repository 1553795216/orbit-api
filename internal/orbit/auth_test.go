package orbit

import (
	"strings"
	"testing"
)

func TestPasswordLength(t *testing.T) {
	for _, n := range []int{7, 8, 11, 12, 128, 129} {
		raw := strings.Repeat("a", n)
		stored, err := password(raw, "test-salt")
		if n < 8 || n > 128 {
			if err == nil || stored != "" {
				t.Errorf("accepted password of length %d", n)
			}
			continue
		}
		if err != nil || !verify(raw, stored) {
			t.Errorf("could not set and verify password of length %d: %v", n, err)
		}
	}
}

func TestMoney(t *testing.T) {
	if money("1234.56") != 1234560000000 || actual("1.000000001") != 1000000001 {
		t.Fail()
	}
	for _, x := range []string{"0", "1.001", "-2", "nan", "1e5", "1000001"} {
		t.Run(x, func(t *testing.T) {
			defer func() {
				if _, ok := recover().(problem); !ok {
					t.Errorf("accepted %s", x)
				}
			}()
			money(x)
		})
	}
}

func TestPublicOrigin(t *testing.T) {
	for _, tc := range []struct {
		origin       string
		local, valid bool
	}{
		{"https://api.example.com", false, true},
		{"https://localhost:3196", false, true},
		{"http://localhost:3196", true, true},
		{"http://127.0.0.1:3196", true, true},
		{"http://localhost:3196", false, false},
		{"https://api.example.com", true, false},
		{"http://0.0.0.0:3196", true, false},
		{"http://localhost.evil.example:3196", true, false},
		{"http://localhost:3196@evil.example", true, false},
		{"http://localhost:3196/path", true, false},
		{"http://localhost:99999", true, false},
		{"http://localhost", true, false},
	} {
		t.Run(tc.origin, func(t *testing.T) {
			c := config{Origin: tc.origin}
			if (c.setOrigin(tc.local) == nil) != tc.valid {
				t.Errorf("unexpected origin validation with LOCAL_HTTP=%v", tc.local)
			}
		})
	}
}
