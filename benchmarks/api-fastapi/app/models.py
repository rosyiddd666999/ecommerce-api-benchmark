from __future__ import annotations

import hashlib
import json
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

ALLOWED_PRODUCT_SORTS = (
    "id",
    "-id",
    "created_at",
    "-created_at",
    "price",
    "-price",
    "title",
    "-title",
)


class ShippingAddressInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    recipient: str = Field(min_length=2, max_length=150)
    phone: str = Field(min_length=8, max_length=32)
    street: str = Field(min_length=3, max_length=255)
    city: str = Field(min_length=2, max_length=100)
    postal_code: str = Field(min_length=3, max_length=20)
    country: str = Field(min_length=2, max_length=2)


class CheckoutItemInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    product_id: int = Field(ge=1)
    quantity: int = Field(ge=1, le=100)
    color: str | None = Field(default=None, max_length=50)


class CheckoutOrderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[CheckoutItemInput] = Field(min_length=1, max_length=50)
    shipping_address: ShippingAddressInput
    coupon_code: str | None = Field(default=None, max_length=50)


class CategoryPayload(BaseModel):
    id: int
    name: str
    slug: str


class ProductPayload(BaseModel):
    id: int
    title: str
    slug: str
    description: str
    price: int
    price_after_discount: int | None
    quantity: int
    sold: int
    colors: list[str]
    category_id: int
    category: CategoryPayload
    image_cover_url: str | None
    images: list[str]
    ratings_average: float | None
    ratings_quantity: int
    active: bool
    created_at: str
    updated_at: str


class PaginationMetaPayload(BaseModel):
    page: int
    limit: int
    total: int
    total_pages: int


class ProductListResponse(BaseModel):
    data: list[ProductPayload]
    meta: PaginationMetaPayload


class PaymentMetadataPayload(BaseModel):
    provider: Literal["mock"] = "mock"
    checkout_url: str
    session_id: str


class CheckoutOrderPayload(BaseModel):
    id: int
    status: str
    payment_status: str
    subtotal: int
    discount: int
    tax: int
    shipping_price: int
    total: int
    payment: PaymentMetadataPayload


class CheckoutOrderResponse(BaseModel):
    data: CheckoutOrderPayload


def compute_checkout_tax(subtotal: int, discount: int = 0) -> int:
    taxable = max(0, subtotal - discount)
    # Match JS Math.round(taxable * 0.02) half-up behavior cleanly with integer math.
    return (taxable * 2 + 50) // 100


def compute_canonical_order_payload_hash(body: CheckoutOrderRequest) -> str:
    canonical_items = [
        {
            "product_id": item.product_id,
            "quantity": item.quantity,
            "color": (item.color.strip() or None) if item.color is not None else None,
        }
        for item in body.items
    ]
    addr = body.shipping_address
    coupon = (body.coupon_code.strip().upper() or None) if body.coupon_code is not None else None
    canonical = {
        "mode": "direct",
        "items": canonical_items,
        "shipping_address": {
            "recipient": addr.recipient.strip(),
            "phone": addr.phone.strip(),
            "street": addr.street.strip(),
            "city": addr.city.strip(),
            "postal_code": addr.postal_code.strip(),
            "country": addr.country.strip().upper(),
        },
        "coupon_code": coupon,
    }
    serialized = json.dumps(canonical, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()
