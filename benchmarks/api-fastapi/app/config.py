from __future__ import annotations

import os
from dataclasses import dataclass
from urllib.parse import urlsplit, urlunsplit


def normalize_asyncmy_url(raw_url: str) -> str:
    parsed = urlsplit(raw_url)
    scheme = parsed.scheme.lower()
    if scheme in ("mysql", "mysql2", "mysql+pymysql"):
        return urlunsplit(("mysql+asyncmy", parsed.netloc, parsed.path, parsed.query, ""))
    if scheme == "mysql+asyncmy":
        return raw_url
    raise ValueError(f"Unsupported DATABASE_URL scheme: {parsed.scheme}")


@dataclass(frozen=True)
class BenchmarkConfig:
    node_env: str
    port: int
    database_url: str
    database_pool_size: int
    shipping_flat_idr: int
    s3_public_url: str
    stripe_success_base_url: str
    benchmark_mode: bool


def load_config(env: dict[str, str] | None = None) -> BenchmarkConfig:
    source = env if env is not None else os.environ
    node_env = source.get("NODE_ENV", "development").strip().lower()
    benchmark_mode = source.get("BENCHMARK_MODE", "false").strip().lower() == "true"

    if node_env == "production" and benchmark_mode:
        raise RuntimeError("FATAL: BENCHMARK_MODE=true is forbidden when NODE_ENV=production")

    port = int(source.get("PORT", "3000"))
    pool_size = int(source.get("DATABASE_POOL_SIZE", "10"))
    shipping_flat_idr = int(source.get("SHIPPING_FLAT_IDR", "15000"))

    if port < 1 or port > 65535:
        raise ValueError(f"Invalid PORT: {port}")
    if pool_size < 1:
        raise ValueError(f"Invalid DATABASE_POOL_SIZE: {pool_size}")
    if shipping_flat_idr < 0:
        raise ValueError(f"Invalid SHIPPING_FLAT_IDR: {shipping_flat_idr}")

    raw_db_url = source.get("DATABASE_URL", "mysql://app:app@127.0.0.1:3306/ecommerce")
    s3_public_url = source.get("S3_PUBLIC_URL", "http://localhost:9000/ecommerce").rstrip("/")
    stripe_success_url = source.get(
        "STRIPE_SUCCESS_URL", "http://localhost:3001/checkout/success"
    ).rstrip("/")
    if stripe_success_url.endswith("/checkout/success"):
        stripe_success_base_url = stripe_success_url[: -len("/checkout/success")]
    else:
        stripe_success_base_url = stripe_success_url

    return BenchmarkConfig(
        node_env=node_env,
        port=port,
        database_url=normalize_asyncmy_url(raw_db_url),
        database_pool_size=pool_size,
        shipping_flat_idr=shipping_flat_idr,
        s3_public_url=s3_public_url,
        stripe_success_base_url=stripe_success_base_url,
        benchmark_mode=benchmark_mode,
    )
