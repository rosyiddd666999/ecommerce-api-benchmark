# syntax=docker/dockerfile:1

FROM ghcr.io/astral-sh/uv:0.6.14 AS uv

FROM python:3.12-slim AS builder
WORKDIR /app

COPY --from=uv /uv /uvx /bin/
COPY benchmarks/api-fastapi/pyproject.toml benchmarks/api-fastapi/.python-version benchmarks/api-fastapi/uv.lock ./

ENV UV_COMPILE_BYTECODE=1
ENV UV_LINK_MODE=copy

RUN uv sync --frozen --no-dev --no-install-project

COPY benchmarks/api-fastapi/app ./app

FROM python:3.12-slim AS runtime
WORKDIR /app

ENV NODE_ENV=benchmark
ENV BENCHMARK_MODE=true
ENV PATH="/app/.venv/bin:$PATH"
ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1

RUN useradd --create-home --shell /bin/sh appuser

COPY --from=builder /app/.venv /app/.venv
COPY --from=builder /app/app /app/app

USER appuser
EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=5 \
  CMD ["python", "-c", "import urllib.request, sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:3000/health', timeout=3).status == 200 else 1)"]

ENTRYPOINT ["granian"]
CMD ["--interface", "asgi", "--host", "0.0.0.0", "--port", "3000", "--workers", "1", "--no-access-log", "app.main:app"]
