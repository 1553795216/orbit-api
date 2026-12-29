package main

import (
	"context"
	"github.com/1553795216/orbit-api/internal/orbit"
	"log"
	"os"
	"os/signal"
	"syscall"
)

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := orbit.Run(ctx); err != nil {
		log.Fatal(err)
	}
}
