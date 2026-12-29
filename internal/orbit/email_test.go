package orbit

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	ses "github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/ses/v20201002"
)

type sesTransport func(*http.Request) (*http.Response, error)

func (f sesTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestSESOfficialClient(t *testing.T) {
	for k, v := range map[string]string{"EMAIL_AUTH": "ses", "AUTH_SECRET": strings.Repeat("aa", 32),
		"TENCENTCLOUD_SECRET_ID": "fake", "TENCENTCLOUD_SECRET_KEY": "test-only", "SES_REGION": "ap-guangzhou",
		"SES_FROM": "test@example.org", "SES_CODE_TEMPLATE_ID": "123", "SES_RESET_TEMPLATE_ID": "456", "SES_NOTICE_TEMPLATE_ID": ""} {
		t.Setenv(k, v)
	}
	m, err := configureSES()
	if err != nil {
		t.Fatal(err)
	}
	client := m.sender.(sesSender).client.(*ses.Client)
	called := false
	client.WithHttpTransport(sesTransport(func(r *http.Request) (*http.Response, error) {
		called = true
		if r.URL.Host != "ses.tencentcloudapi.com" || r.URL.Scheme != "https" || r.Header.Get("X-TC-Action") != "SendEmail" || r.Header.Get("Authorization") == "" {
			t.Error("unexpected SES API request")
		}
		var body struct {
			Template struct {
				TemplateID   uint64
				TemplateData string
			}
		}
		if json.NewDecoder(r.Body).Decode(&body) != nil || body.Template.TemplateID != 456 || !strings.Contains(body.Template.TemplateData, "#reset=") {
			t.Error("reset template not serialized")
		}
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"Response":{"MessageId":"test","RequestId":"local"}}`))}, nil
	}))
	err = m.sender.send(context.Background(), message{"to@example.org", "reset", "Test", Object{"url": "https://example.org/login#reset=test"}})
	if !called || err != nil {
		t.Fatalf("SES client test: %v", err)
	}
}

type capturingSES struct{ request *ses.SendEmailRequest }

func (c *capturingSES) SendEmailWithContext(ctx context.Context, r *ses.SendEmailRequest) (*ses.SendEmailResponse, error) {
	c.request = r
	return &ses.SendEmailResponse{}, nil
}

func TestSESTemplate(t *testing.T) {
	client := &capturingSES{}
	mailer := sesSender{client: client, from: "sender@example.org", templates: map[string]uint64{"code": 123}}
	m := message{"user@example.net", "code", "Orbit API", Object{"code": "001234", "purpose": "登录"}}
	if err := mailer.send(context.Background(), m); err != nil {
		t.Fatal(err)
	}
	r := client.request
	var vars map[string]string
	if r.Simple != nil || *r.TriggerType != 1 || len(r.Destination) != 1 || *r.Destination[0] != m.To || *r.FromEmailAddress != mailer.from || *r.Template.TemplateID != 123 ||
		json.Unmarshal([]byte(*r.Template.TemplateData), &vars) != nil || vars["code"] != "001234" {
		t.Fatal("invalid template request")
	}
}
func TestMailAddress(t *testing.T) {
	if address("  Member+TAG@Example.COM ") != "member+tag@example.com" {
		t.Fatal("normalization")
	}
	for _, s := range []string{"ab", "a@b", "X <a@mail.com>", "a@x.org\r\nCc:b@x.com", "one..two@example.org", "1@-bad.com", "a@x.com,b@x.com"} {
		t.Run(s, func(t *testing.T) {
			defer func() {
				if recover() == nil {
					t.Fatal("accepted invalid address")
				}
			}()
			address(s)
		})
	}
}
func TestMFASecretBinding(t *testing.T) {
	m := &emailService{key: make([]byte, 32)}
	blob := m.seal("user1", "test")
	if m.open("user1", blob) != "test" {
		t.Fatal("roundtrip")
	}
	defer func() {
		if recover() == nil {
			t.Fatal("accepted another account")
		}
	}()
	m.open("user2", blob)
}
func TestEmailDisabled(t *testing.T) {
	t.Setenv("EMAIL_AUTH", "")
	_, err := configureSES()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("EMAIL_AUTH", "ses")
	t.Setenv("AUTH_SECRET", "")
	if _, err = configureSES(); err == nil {
		t.Fatal("missing credentials should fail closed")
	}
}
