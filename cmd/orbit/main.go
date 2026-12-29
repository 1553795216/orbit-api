package main

import (
	"context"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"

	"github.com/1553795216/orbit-api/internal/orbit"
)

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if len(os.Args) > 1 {
		result, err := orbit.AdminCommand(ctx, os.Args[1:])
		if err != nil {
			log.Fatal(err)
		}
		fmt.Println(result)
		return
	}
	if err := orbit.Run(ctx); err != nil {
		log.Fatal(err)
	}
}
