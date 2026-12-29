FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download && go mod verify
COPY cmd/ ./cmd/
COPY internal/ ./internal/
RUN CGO_ENABLED=0 go build -mod=readonly -trimpath -ldflags="-s -w" -o /orbit ./cmd/orbit

FROM alpine:3.23
WORKDIR /app
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /orbit /app/orbit
COPY postgres.sql ./
COPY public/ ./public/
COPY internal/orbit/reference.json ./internal/orbit/reference.json
USER 1000:1000
ENV HOST=0.0.0.0 PORT=3180
EXPOSE 3180
ENTRYPOINT ["/app/orbit"]
