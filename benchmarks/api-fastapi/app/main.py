from __future__ import annotations

import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from .config import BenchmarkConfig, load_config
from .models import (
    ALLOWED_PRODUCT_SORTS,
    CheckoutOrderRequest,
    CheckoutOrderResponse,
    ProductListResponse,
    compute_canonical_order_payload_hash,
)
from .store import BenchmarkAppError, BenchmarkStore, SqlAlchemyBenchmarkStore

APP_VERSION = "0.1.0"
MAX_IDEMPOTENCY_KEY_LENGTH = 100
PROCESS_STARTED_AT = time.monotonic()


def _parse_optional_int(
    raw: str | None, field: str, min_val: int, max_val: int | None = None
) -> int | None:
    if raw is None or raw.strip() == "":
        return None
    try:
        parsed = int(raw)
    except ValueError as exc:
        raise BenchmarkAppError(
            400,
            "VALIDATION_ERROR",
            "Request validation failed",
            [{"path": f"query.{field}", "message": f"Expected integer >= {min_val}"}],
        ) from exc

    if parsed < min_val or (max_val is not None and parsed > max_val):
        msg = (
            f"Expected integer between {min_val} and {max_val}"
            if max_val is not None
            else f"Expected integer >= {min_val}"
        )
        raise BenchmarkAppError(
            400,
            "VALIDATION_ERROR",
            "Request validation failed",
            [{"path": f"query.{field}", "message": msg}],
        )
    return parsed


def _resolve_request_id(request: Request) -> str:
    raw = request.headers.get("x-request-id", "").strip()
    return raw if raw else str(uuid.uuid4())


def _error_response(
    *,
    request: Request,
    status_code: int,
    code: str,
    message: str,
    details: list[dict[str, str]] | None = None,
) -> JSONResponse:
    request_id = _resolve_request_id(request)
    error_body: dict[str, Any] = {
        "code": code,
        "message": message,
        "request_id": request_id,
    }
    if details:
        error_body["details"] = details
    return JSONResponse(
        status_code=status_code,
        content={"error": error_body},
        headers={"X-Request-Id": request_id},
    )


def create_app(
    config: BenchmarkConfig | None = None,
    store: BenchmarkStore | None = None,
) -> FastAPI:
    resolved_config = config or load_config()
    resolved_store: BenchmarkStore = store or SqlAlchemyBenchmarkStore(
        database_url=resolved_config.database_url,
        pool_size=resolved_config.database_pool_size,
        s3_public_url=resolved_config.s3_public_url,
        stripe_success_base_url=resolved_config.stripe_success_base_url,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        try:
            yield
        finally:
            await resolved_store.close()

    app = FastAPI(
        title="Ecommerce API Benchmark (FastAPI)",
        version=APP_VERSION,
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )

    @app.exception_handler(BenchmarkAppError)
    async def handle_app_error(request: Request, exc: BenchmarkAppError) -> JSONResponse:
        return _error_response(
            request=request,
            status_code=exc.status_code,
            code=exc.code,
            message=exc.message,
            details=exc.details,
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        details = [
            {
                "path": ".".join(str(part) for part in err.get("loc", ())),
                "message": str(err.get("msg", "Invalid value")),
            }
            for err in exc.errors()
        ]
        return _error_response(
            request=request,
            status_code=400,
            code="VALIDATION_ERROR",
            message="Request validation failed",
            details=details,
        )

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = "NOT_FOUND" if exc.status_code == 404 else "INTERNAL_ERROR"
        message = "Route not found" if exc.status_code == 404 else str(exc.detail)
        return _error_response(
            request=request,
            status_code=exc.status_code,
            code=code,
            message=message,
        )

    @app.get("/health")
    async def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "uptime_seconds": int(time.monotonic() - PROCESS_STARTED_AT),
            "version": APP_VERSION,
        }

    @app.get("/api/v1/products", response_model=ProductListResponse)
    async def list_products(
        page: str | None = None,
        limit: str | None = None,
        sort: str | None = None,
        category_id: str | None = None,
        min_price: str | None = None,
        max_price: str | None = None,
        q: str | None = None,
    ) -> ProductListResponse:
        parsed_page = _parse_optional_int(page, "page", 1, 10_000) or 1
        parsed_limit = _parse_optional_int(limit, "limit", 1, 100) or 20
        parsed_category_id = _parse_optional_int(category_id, "category_id", 1)
        parsed_min_price = _parse_optional_int(min_price, "min_price", 0)
        parsed_max_price = _parse_optional_int(max_price, "max_price", 0)

        if (
            parsed_min_price is not None
            and parsed_max_price is not None
            and parsed_min_price > parsed_max_price
        ):
            raise BenchmarkAppError(
                400,
                "VALIDATION_ERROR",
                "Request validation failed",
                [{"path": "query.min_price", "message": "min_price cannot exceed max_price"}],
            )

        sort_value = sort if sort is not None else "id"
        if sort_value not in ALLOWED_PRODUCT_SORTS:
            raise BenchmarkAppError(
                400,
                "VALIDATION_ERROR",
                "Request validation failed",
                [{"path": "query.sort", "message": f"Unsupported sort '{sort_value}'"}],
            )

        return await resolved_store.list_products(
            page=parsed_page,
            limit=parsed_limit,
            sort=sort_value,
            category_id=parsed_category_id,
            min_price=parsed_min_price,
            max_price=parsed_max_price,
            q=q,
        )

    @app.post("/api/v1/orders", status_code=201, response_model=CheckoutOrderResponse)
    async def create_order(body: CheckoutOrderRequest, request: Request) -> CheckoutOrderResponse:
        if not resolved_config.benchmark_mode:
            raise BenchmarkAppError(401, "UNAUTHENTICATED", "Authentication required")

        raw_user_id = request.headers.get("x-benchmark-user", "").strip()
        try:
            user_id = int(raw_user_id)
        except ValueError as exc:
            raise BenchmarkAppError(401, "UNAUTHENTICATED", "Authentication required") from exc
        if user_id < 1:
            raise BenchmarkAppError(401, "UNAUTHENTICATED", "Authentication required")

        idempotency_key = request.headers.get("idempotency-key", "").strip()
        if not idempotency_key or len(idempotency_key) > MAX_IDEMPOTENCY_KEY_LENGTH:
            raise BenchmarkAppError(
                400,
                "VALIDATION_ERROR",
                "Request validation failed",
                [
                    {
                        "path": "headers.idempotency-key",
                        "message": (
                            f"Idempotency-Key header is required "
                            f"(1-{MAX_IDEMPOTENCY_KEY_LENGTH} characters)"
                        ),
                    }
                ],
            )

        payload_hash = compute_canonical_order_payload_hash(body)
        order = await resolved_store.create_order(
            user_id=user_id,
            body=body,
            idempotency_key=idempotency_key,
            payload_hash=payload_hash,
            shipping_flat_idr=resolved_config.shipping_flat_idr,
        )
        return CheckoutOrderResponse(data=order)

    return app


app = create_app()
