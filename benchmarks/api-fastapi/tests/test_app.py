from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.config import BenchmarkConfig, load_config
from app.main import create_app
from app.models import (
    CategoryPayload,
    CheckoutOrderPayload,
    CheckoutOrderRequest,
    PaginationMetaPayload,
    PaymentMetadataPayload,
    ProductListResponse,
    ProductPayload,
    ShippingAddressInput,
    compute_canonical_order_payload_hash,
    compute_checkout_tax,
)
from app.store import BenchmarkAppError


class InMemoryBenchmarkStore:
    def __init__(self) -> None:
        self._products = [
            ProductPayload(
                id=i,
                title=f"Product {i:05d}",
                slug=f"product-{i:05d}",
                description=f"Description for product {i}",
                price=100_000 + i * 1_000,
                price_after_discount=None,
                quantity=1_000_000,
                sold=0,
                colors=["black", "white"],
                category_id=1,
                category=CategoryPayload(id=1, name="Category 01", slug="category-01"),
                image_cover_url=f"http://localhost:9000/ecommerce/products/{i}/cover.webp",
                images=[],
                ratings_average=None,
                ratings_quantity=0,
                active=True,
                created_at="2026-01-01T00:00:00.000Z",
                updated_at="2026-01-01T00:00:00.000Z",
            )
            for i in range(1, 26)
        ]
        self._orders: dict[tuple[int, str], tuple[str, CheckoutOrderPayload]] = {}
        self._next_id = 1

    async def list_products(
        self,
        *,
        page: int,
        limit: int,
        sort: str,
        category_id: int | None = None,
        min_price: int | None = None,
        max_price: int | None = None,
        q: str | None = None,
    ) -> ProductListResponse:
        filtered = [
            p for p in self._products if category_id is None or p.category_id == category_id
        ]
        offset = (page - 1) * limit
        page_items = filtered[offset : offset + limit]
        total = len(filtered)
        total_pages = (total + limit - 1) // limit if total else 0
        return ProductListResponse(
            data=page_items,
            meta=PaginationMetaPayload(
                page=page,
                limit=limit,
                total=total,
                total_pages=total_pages,
            ),
        )

    async def create_order(
        self,
        *,
        user_id: int,
        body: CheckoutOrderRequest,
        idempotency_key: str,
        payload_hash: str,
        shipping_flat_idr: int,
    ) -> CheckoutOrderPayload:
        key = (user_id, idempotency_key)
        if key in self._orders:
            stored_hash, stored_order = self._orders[key]
            if stored_hash != payload_hash:
                raise BenchmarkAppError(409, "IDEMPOTENCY_CONFLICT", "Idempotency conflict")
            return stored_order

        subtotal = 0
        for item in body.items:
            product = next((p for p in self._products if p.id == item.product_id), None)
            if product is None or not product.active:
                raise BenchmarkAppError(404, "NOT_FOUND", "Product not found")
            if item.quantity > product.quantity:
                raise BenchmarkAppError(409, "INSUFFICIENT_STOCK", "Insufficient stock")
            product.quantity -= item.quantity
            product.sold += item.quantity
            subtotal += (product.price_after_discount or product.price) * item.quantity

        order_id = self._next_id
        self._next_id += 1
        tax = compute_checkout_tax(subtotal, 0)
        total = subtotal + tax + shipping_flat_idr
        session_id = f"cs_mock_{order_id}_pyunit"
        payload = CheckoutOrderPayload(
            id=order_id,
            status="pending",
            payment_status="pending",
            subtotal=subtotal,
            discount=0,
            tax=tax,
            shipping_price=shipping_flat_idr,
            total=total,
            payment=PaymentMetadataPayload(
                provider="mock",
                session_id=session_id,
                checkout_url=f"http://localhost:3001/checkout/mock?session_id={session_id}&order_id={order_id}",
            ),
        )
        self._orders[key] = (payload_hash, payload)
        return payload

    async def close(self) -> None:
        return None


def _make_config(benchmark_mode: bool = True) -> BenchmarkConfig:
    return BenchmarkConfig(
        node_env="benchmark",
        port=3000,
        database_url="mysql+asyncmy://app:app@127.0.0.1:3306/ecommerce",
        database_pool_size=10,
        shipping_flat_idr=15_000,
        s3_public_url="http://localhost:9000/ecommerce",
        stripe_success_base_url="http://localhost:3001",
        benchmark_mode=benchmark_mode,
    )


def _valid_order_body(product_id: int = 1, quantity: int = 2) -> dict:
    return {
        "items": [{"product_id": product_id, "quantity": quantity, "color": "black"}],
        "shipping_address": {
            "recipient": "Benchmark",
            "phone": "0800000000",
            "street": "Jl. Benchmark 1",
            "city": "Bandung",
            "postal_code": "40123",
            "country": "ID",
        },
    }


def test_refuses_benchmark_mode_in_production() -> None:
    with pytest.raises(RuntimeError, match="BENCHMARK_MODE=true is forbidden"):
        load_config({"NODE_ENV": "production", "BENCHMARK_MODE": "true"})


def test_canonical_hash_and_tax_match_js_contract() -> None:
    assert compute_checkout_tax(125, 0) == 3
    req_a = CheckoutOrderRequest(
        items=[{"product_id": 1, "quantity": 2, "color": "black"}],
        shipping_address=ShippingAddressInput(
            recipient="Benchmark",
            phone="0800000000",
            street="Jl. Benchmark 1",
            city="Bandung",
            postal_code="40123",
            country="ID",
        ),
    )
    req_b = CheckoutOrderRequest(
        items=[{"product_id": 1, "quantity": 2, "color": " black "}],
        shipping_address=ShippingAddressInput(
            recipient=" Benchmark ",
            phone="0800000000",
            street="Jl. Benchmark 1",
            city="Bandung",
            postal_code="40123",
            country="id",
        ),
        coupon_code="  ",
    )
    assert compute_canonical_order_payload_hash(req_a) == compute_canonical_order_payload_hash(
        req_b
    )


def test_rejects_benchmark_header_when_disabled() -> None:
    app = create_app(config=_make_config(benchmark_mode=False), store=InMemoryBenchmarkStore())
    with TestClient(app) as client:
        res = client.post(
            "/api/v1/orders",
            json=_valid_order_body(),
            headers={"X-Benchmark-User": "1", "Idempotency-Key": "disabled-1"},
        )
        assert res.status_code == 401
        assert res.json()["error"]["code"] == "UNAUTHENTICATED"


def test_track_a_contract_endpoints() -> None:
    app = create_app(config=_make_config(benchmark_mode=True), store=InMemoryBenchmarkStore())
    with TestClient(app) as client:
        health = client.get("/health")
        assert health.status_code == 200
        assert health.json()["status"] == "ok"

        products = client.get("/api/v1/products?category_id=1&page=1&limit=20&sort=id")
        assert products.status_code == 200
        assert len(products.json()["data"]) == 20
        assert products.json()["meta"]["total"] == 25

        bad_query = client.get("/api/v1/products?limit=999")
        assert bad_query.status_code == 400
        assert bad_query.json()["error"]["code"] == "VALIDATION_ERROR"

        missing_user = client.post(
            "/api/v1/orders",
            json=_valid_order_body(),
            headers={"Idempotency-Key": "k-1"},
        )
        assert missing_user.status_code == 401
        assert missing_user.json()["error"]["code"] == "UNAUTHENTICATED"

        missing_idem = client.post(
            "/api/v1/orders",
            json=_valid_order_body(),
            headers={"X-Benchmark-User": "1"},
        )
        assert missing_idem.status_code == 400
        assert missing_idem.json()["error"]["code"] == "VALIDATION_ERROR"

        missing_prod = client.post(
            "/api/v1/orders",
            json=_valid_order_body(product_id=999999, quantity=1),
            headers={"X-Benchmark-User": "1", "Idempotency-Key": "k-404"},
        )
        assert missing_prod.status_code == 404
        assert missing_prod.json()["error"]["code"] == "NOT_FOUND"

        created = client.post(
            "/api/v1/orders",
            json=_valid_order_body(product_id=1, quantity=2),
            headers={"X-Benchmark-User": "1", "Idempotency-Key": "k-ok"},
        )
        assert created.status_code == 201
        order_data = created.json()["data"]
        assert order_data["subtotal"] == 202_000
        assert order_data["tax"] == 4_040
        assert order_data["total"] == 221_040

        replayed = client.post(
            "/api/v1/orders",
            json=_valid_order_body(product_id=1, quantity=2),
            headers={"X-Benchmark-User": "1", "Idempotency-Key": "k-ok"},
        )
        assert replayed.status_code == 201
        assert replayed.json()["data"]["id"] == order_data["id"]

        conflict = client.post(
            "/api/v1/orders",
            json=_valid_order_body(product_id=1, quantity=3),
            headers={"X-Benchmark-User": "1", "Idempotency-Key": "k-ok"},
        )
        assert conflict.status_code == 409
        assert conflict.json()["error"]["code"] == "IDEMPOTENCY_CONFLICT"
