# syntax=docker/dockerfile:1

FROM rust:1.100-slim-bookworm AS builder
WORKDIR /app

COPY benchmarks/api-rust-axum/Cargo.toml benchmarks/api-rust-axum/Cargo.lock benchmarks/api-rust-axum/rust-toolchain.toml ./
RUN mkdir -p src && printf 'fn main() {}\n' > src/main.rs && cargo build --release && rm -rf src

COPY benchmarks/api-rust-axum/src ./src
RUN touch src/main.rs && cargo build --release

FROM debian:bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --shell /bin/sh appuser

ENV NODE_ENV=benchmark
ENV BENCHMARK_MODE=true

COPY --from=builder /app/target/release/api-rust-axum /usr/local/bin/api-rust-axum

USER appuser
EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=5 \
  CMD ["curl", "-fsS", "http://127.0.0.1:3000/health"]

ENTRYPOINT ["api-rust-axum"]
