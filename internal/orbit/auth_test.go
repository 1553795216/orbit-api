package orbit

import "testing"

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
