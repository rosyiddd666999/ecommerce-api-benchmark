from __future__ import annotations

import json
import math
import uuid
from datetime import UTC, datetime
from typing import Any, Protocol

from sqlalchemy import bindparam, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from .models import (
    CategoryPayload,
    CheckoutOrderPayload,
    CheckoutOrderRequest,
    PaginationMetaPayload,
    PaymentMetadataPayload,
    ProductListResponse,
    ProductPayload,
    compute_checkout_tax,
)

ORDER_BY_SQL: dict[str, str] = {
    "id": "p.id ASC",
    "-id": "p.id DESC",
    "created_at": "p.created_at ASC, p.id ASC",
    "-created_at": "p.created_at DESC, p.id DESC",
    "price": "p.price ASC, p.id ASC",
    "-price": "p.price DESC, p.id DESC",
    "title": "p.title ASC, p.id ASC",
    "-title": "p.title DESC, p.id DESC",
}


class BenchmarkAppError(Exception):
    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: list[dict[str, str]] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details


class BenchmarkStore(Protocol):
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
    ) -> ProductListResponse: ...

    async def create_order(
        self,
        *,
        user_id: int,
        body: CheckoutOrderRequest,
        idempotency_key: str,
        payload_hash: str,
        shipping_flat_idr: int,
    ) -> CheckoutOrderPayload: ...

    async def close(self) -> None: ...


def _parse_json_str_list(raw: Any) -> list[str]:
    if isinstance(raw, list):
        return [str(v) for v in raw]
    if isinstance(raw, str) and raw:
        try:
            parsed = json.loads(raw)
            return [str(v) for v in parsed] if isinstance(parsed, list) else []
        except json.JSONDecodeError:
            return []
    return []


def _to_iso_utc(val: Any) -> str:
    if isinstance(val, datetime):
        dt = val if val.tzinfo is not None else val.replace(tzinfo=UTC)
        return dt.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    return str(val)


def _is_duplicate_entry(exc: IntegrityError) -> bool:
    orig = getattr(exc, "orig", None)
    args = getattr(orig, "args", ())
    return bool(args and args[0] == 1062)


class SqlAlchemyBenchmarkStore:
    def __init__(
        self,
        *,
        database_url: str,
        pool_size: int,
        s3_public_url: str,
        stripe_success_base_url: str,
    ) -> None:
        self._engine: AsyncEngine = create_async_engine(
            database_url,
            pool_size=pool_size,
            max_overflow=0,
            pool_pre_ping=True,
        )
        self._s3_public_url = s3_public_url.rstrip("/")
        self._stripe_success_base_url = stripe_success_base_url.rstrip("/")

    def _resolve_asset_url(self, key: str | None) -> str | None:
        if not key:
            return None
        return f"{self._s3_public_url}/{key.lstrip('/')}"

    def _build_payment(self, order_id: int, session_id: str) -> PaymentMetadataPayload:
        return PaymentMetadataPayload(
            provider="mock",
            session_id=session_id,
            checkout_url=(
                f"{self._stripe_success_base_url}/checkout/mock"
                f"?session_id={session_id}&order_id={order_id}"
            ),
        )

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
        conditions = ["p.active = 1"]
        params: dict[str, Any] = {
            "limit": limit,
            "offset": (page - 1) * limit,
        }

        if category_id is not None:
            conditions.append("p.category_id = :category_id")
            params["category_id"] = category_id
        if min_price is not None:
            conditions.append("p.price >= :min_price")
            params["min_price"] = min_price
        if max_price is not None:
            conditions.append("p.price <= :max_price")
            params["max_price"] = max_price
        trimmed_q = q.strip() if q else ""
        if trimmed_q:
            escaped = trimmed_q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            conditions.append("p.title LIKE :search_q")
            params["search_q"] = f"%{escaped}%"

        where_sql = " AND ".join(conditions)
        order_by_sql = ORDER_BY_SQL[sort]

        list_stmt = text(
            f"""
            SELECT
                p.id, p.title, p.slug, p.description, p.price, p.price_after_discount,
                p.quantity, p.sold, p.colors, p.category_id,
                c.name AS category_name, c.slug AS category_slug,
                p.image_cover_key, p.images, p.ratings_average, p.ratings_quantity,
                p.active, p.created_at, p.updated_at
            FROM products p
            INNER JOIN categories c ON c.id = p.category_id
            WHERE {where_sql}
            ORDER BY {order_by_sql}
            LIMIT :limit OFFSET :offset
            """
        )
        count_stmt = text(f"SELECT COUNT(*) AS total FROM products p WHERE {where_sql}")

        async with self._engine.connect() as conn:
            list_res = await conn.execute(list_stmt, params)
            rows = list_res.mappings().all()
            count_res = await conn.execute(count_stmt, params)
            total = int(count_res.scalar_one() or 0)

        items = [
            ProductPayload(
                id=int(row["id"]),
                title=row["title"],
                slug=row["slug"],
                description=row["description"],
                price=int(row["price"]),
                price_after_discount=(
                    int(row["price_after_discount"])
                    if row["price_after_discount"] is not None
                    else None
                ),
                quantity=int(row["quantity"]),
                sold=int(row["sold"]),
                colors=_parse_json_str_list(row["colors"]),
                category_id=int(row["category_id"]),
                category=CategoryPayload(
                    id=int(row["category_id"]),
                    name=row["category_name"],
                    slug=row["category_slug"],
                ),
                image_cover_url=self._resolve_asset_url(row["image_cover_key"]),
                images=[
                    self._resolve_asset_url(k) or k for k in _parse_json_str_list(row["images"])
                ],
                ratings_average=(
                    float(row["ratings_average"]) if row["ratings_average"] is not None else None
                ),
                ratings_quantity=int(row["ratings_quantity"]),
                active=bool(row["active"]),
                created_at=_to_iso_utc(row["created_at"]),
                updated_at=_to_iso_utc(row["updated_at"]),
            )
            for row in rows
        ]

        total_pages = 0 if total == 0 else math.ceil(total / limit)
        return ProductListResponse(
            data=items,
            meta=PaginationMetaPayload(
                page=page,
                limit=limit,
                total=total,
                total_pages=total_pages,
            ),
        )

    async def _find_order_by_idempotency(
        self, user_id: int, idempotency_key: str
    ) -> dict[str, Any] | None:
        stmt = text(
            """
            SELECT id, status, payment_status, subtotal, discount, tax, shipping_price, total,
                   idempotency_payload_hash, stripe_session_id
            FROM orders
            WHERE user_id = :user_id AND idempotency_key = :idempotency_key
            LIMIT 1
            """
        )
        async with self._engine.connect() as conn:
            res = await conn.execute(stmt, {"user_id": user_id, "idempotency_key": idempotency_key})
            row = res.mappings().first()
            return dict(row) if row is not None else None

    def _to_order_payload(self, row: dict[str, Any]) -> CheckoutOrderPayload:
        order_id = int(row["id"])
        session_id = row["stripe_session_id"] or f"cs_mock_{order_id}"
        return CheckoutOrderPayload(
            id=order_id,
            status=row["status"],
            payment_status=row["payment_status"],
            subtotal=int(row["subtotal"]),
            discount=int(row["discount"]),
            tax=int(row["tax"]),
            shipping_price=int(row["shipping_price"]),
            total=int(row["total"]),
            payment=self._build_payment(order_id, session_id),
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
        existing = await self._find_order_by_idempotency(user_id, idempotency_key)
        if existing is not None:
            if existing["idempotency_payload_hash"] != payload_hash:
                raise BenchmarkAppError(
                    409,
                    "IDEMPOTENCY_CONFLICT",
                    "Idempotency-Key was already used with a different checkout payload",
                )
            return self._to_order_payload(existing)

        requested_by_product: dict[int, int] = {}
        for item in body.items:
            requested_by_product[item.product_id] = (
                requested_by_product.get(item.product_id, 0) + item.quantity
            )
        sorted_product_ids = sorted(requested_by_product.keys())

        lock_stmt = text(
            """
            SELECT id, title, price, price_after_discount, quantity, colors, active
            FROM products
            WHERE id IN :product_ids
            ORDER BY id ASC
            FOR UPDATE
            """
        ).bindparams(bindparam("product_ids", expanding=True))

        try:
            async with self._engine.begin() as conn:
                user_row = (
                    await conn.execute(
                        text("SELECT id FROM users WHERE id = :user_id LIMIT 1"),
                        {"user_id": user_id},
                    )
                ).first()
                if user_row is None:
                    raise BenchmarkAppError(404, "NOT_FOUND", "User not found")

                locked_rows = (
                    (await conn.execute(lock_stmt, {"product_ids": sorted_product_ids}))
                    .mappings()
                    .all()
                )
                product_map = {int(r["id"]): r for r in locked_rows}

                for product_id in sorted_product_ids:
                    product = product_map.get(product_id)
                    if product is None or not product["active"]:
                        raise BenchmarkAppError(404, "NOT_FOUND", "Product not found")
                    needed = requested_by_product[product_id]
                    avail = int(product["quantity"])
                    if needed > avail:
                        raise BenchmarkAppError(
                            409,
                            "INSUFFICIENT_STOCK",
                            (
                                f"Insufficient stock for product {product_id}: "
                                f"requested {needed}, available {avail}"
                            ),
                        )

                subtotal = 0
                prepared_items: list[dict[str, Any]] = []
                for idx, item in enumerate(body.items):
                    product = product_map[item.product_id]
                    color = item.color.strip() or None if item.color is not None else None
                    avail_colors = _parse_json_str_list(product["colors"])
                    if color is not None and avail_colors and color not in avail_colors:
                        raise BenchmarkAppError(
                            400,
                            "VALIDATION_ERROR",
                            "Request validation failed",
                            [
                                {
                                    "path": f"body.items.{idx}.color",
                                    "message": (
                                        f"Color '{color}' is not available "
                                        f"for product {item.product_id}"
                                    ),
                                }
                            ],
                        )
                    unit_price = (
                        int(product["price_after_discount"])
                        if product["price_after_discount"] is not None
                        else int(product["price"])
                    )
                    line_total = unit_price * item.quantity
                    subtotal += line_total
                    prepared_items.append(
                        {
                            "product_id": int(product["id"]),
                            "product_title": product["title"],
                            "quantity": item.quantity,
                            "color": color,
                            "unit_price": unit_price,
                            "line_total": line_total,
                        }
                    )

                discount = 0
                tax = compute_checkout_tax(subtotal, discount)
                shipping_price = shipping_flat_idr
                total = subtotal + tax + shipping_price

                for product_id in sorted_product_ids:
                    dec = requested_by_product[product_id]
                    await conn.execute(
                        text(
                            "UPDATE products "
                            "SET quantity = quantity - :dec, sold = sold + :dec "
                            "WHERE id = :product_id"
                        ),
                        {"dec": dec, "product_id": product_id},
                    )

                order_insert = await conn.execute(
                    text(
                        """
                        INSERT INTO orders
                        (user_id, status, payment_status, subtotal, discount, tax,
                         shipping_price, total, shipping_address, idempotency_key,
                         idempotency_payload_hash)
                        VALUES
                        (:user_id, 'pending', 'pending', :subtotal, :discount, :tax,
                         :shipping_price, :total, :shipping_address, :idempotency_key,
                         :payload_hash)
                        """
                    ),
                    {
                        "user_id": user_id,
                        "subtotal": subtotal,
                        "discount": discount,
                        "tax": tax,
                        "shipping_price": shipping_price,
                        "total": total,
                        "shipping_address": json.dumps(
                            body.shipping_address.model_dump(), separators=(",", ":")
                        ),
                        "idempotency_key": idempotency_key,
                        "payload_hash": payload_hash,
                    },
                )
                order_id = int(order_insert.lastrowid)
                session_id = f"cs_mock_{order_id}_{uuid.uuid4().hex[:12]}"

                await conn.execute(
                    text("UPDATE orders SET stripe_session_id = :sid WHERE id = :order_id"),
                    {"sid": session_id, "order_id": order_id},
                )

                await conn.execute(
                    text(
                        """
                        INSERT INTO order_items
                        (order_id, product_id, product_title, quantity, color, unit_price,
                         line_total)
                        VALUES
                        (:order_id, :product_id, :product_title, :quantity, :color, :unit_price,
                         :line_total)
                        """
                    ),
                    [{"order_id": order_id, **item} for item in prepared_items],
                )

                await conn.execute(
                    text("INSERT INTO outbox (topic, payload) VALUES (:topic, :payload)"),
                    {
                        "topic": "email.order_created",
                        "payload": json.dumps(
                            {
                                "order_id": order_id,
                                "user_id": user_id,
                                "subtotal": subtotal,
                                "discount": discount,
                                "tax": tax,
                                "shipping_price": shipping_price,
                                "total": total,
                            },
                            separators=(",", ":"),
                        ),
                    },
                )

                return CheckoutOrderPayload(
                    id=order_id,
                    status="pending",
                    payment_status="pending",
                    subtotal=subtotal,
                    discount=discount,
                    tax=tax,
                    shipping_price=shipping_price,
                    total=total,
                    payment=self._build_payment(order_id, session_id),
                )
        except IntegrityError as exc:
            if _is_duplicate_entry(exc):
                raced = await self._find_order_by_idempotency(user_id, idempotency_key)
                if raced is not None:
                    if raced["idempotency_payload_hash"] != payload_hash:
                        raise BenchmarkAppError(
                            409,
                            "IDEMPOTENCY_CONFLICT",
                            "Idempotency-Key was already used with a different checkout payload",
                        ) from exc
                    return self._to_order_payload(raced)
            raise

    async def close(self) -> None:
        await self._engine.dispose()
