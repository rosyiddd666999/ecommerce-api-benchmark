import {
  and,
  asc,
  desc,
  eq,
  gte,
  like,
  lte,
  ne,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Database } from "../db";
import {
  isDuplicateKeyError,
  isForeignKeyMissingParentError,
} from "../db/errors";
import { categories, products } from "../db/schema/catalog";
import {
  ConflictError,
  NotFoundAppError,
  ValidationAppError,
} from "../errors/app-error";
import { resolvePublicAssetUrl } from "../media/url";
import type { CategoryRepository } from "./category-repository";
import { resolveUniqueSlug } from "./slug";

export const ALLOWED_PRODUCT_SORTS = [
  "id",
  "-id",
  "created_at",
  "-created_at",
  "price",
  "-price",
  "title",
  "-title",
] as const;

export type ProductSort = (typeof ALLOWED_PRODUCT_SORTS)[number];

export interface EmbeddedCategory {
  id: number;
  name: string;
  slug: string;
}

export interface ProductRecord {
  id: number;
  title: string;
  slug: string;
  description: string;
  price: number;
  priceAfterDiscount: number | null;
  quantity: number;
  sold: number;
  colors: string[];
  categoryId: number;
  category: EmbeddedCategory;
  imageCoverKey: string | null;
  images: string[];
  ratingsAverage: number | null;
  ratingsQuantity: number;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicProduct {
  id: number;
  title: string;
  slug: string;
  description: string;
  price: number;
  price_after_discount: number | null;
  quantity: number;
  sold: number;
  colors: string[];
  category_id: number;
  category: EmbeddedCategory;
  image_cover_url: string | null;
  images: string[];
  ratings_average: number | null;
  ratings_quantity: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  total_pages: number;
}

export interface ProductListQuery {
  page: number;
  limit: number;
  sort: ProductSort;
  categoryId?: number;
  minPrice?: number;
  maxPrice?: number;
  q?: string;
}

export interface CreateProductInput {
  title: string;
  description: string;
  price: number;
  priceAfterDiscount?: number | null;
  quantity: number;
  categoryId: number;
  colors?: string[];
  active?: boolean;
}

export interface UpdateProductInput {
  title?: string;
  description?: string;
  price?: number;
  priceAfterDiscount?: number | null;
  quantity?: number;
  categoryId?: number;
  colors?: string[];
  active?: boolean;
}

export const MAX_GALLERY_IMAGES = 5;

export type ProductImageKind = "cover" | "gallery";

export interface ProductRepository {
  list(
    query: ProductListQuery,
  ): Promise<{ items: ProductRecord[]; total: number }>;
  findById(
    id: number,
    options?: { includeInactive?: boolean },
  ): Promise<ProductRecord | null>;
  create(input: CreateProductInput): Promise<ProductRecord>;
  update(id: number, input: UpdateProductInput): Promise<ProductRecord>;
  softDelete(id: number): Promise<void>;
  attachImage(
    id: number,
    objectKey: string,
    kind: ProductImageKind,
  ): Promise<ProductRecord>;
  detachImage(id: number, objectKey: string): Promise<ProductRecord>;
}

export function toPublicProduct(
  product: ProductRecord,
  publicAssetBaseUrl: string,
): PublicProduct {
  const imageUrls = product.images
    .map((key) => resolvePublicAssetUrl(key, publicAssetBaseUrl))
    .filter((url): url is string => url !== null);

  return {
    id: product.id,
    title: product.title,
    slug: product.slug,
    description: product.description,
    price: product.price,
    price_after_discount: product.priceAfterDiscount,
    quantity: product.quantity,
    sold: product.sold,
    colors: product.colors,
    category_id: product.categoryId,
    category: product.category,
    image_cover_url: resolvePublicAssetUrl(
      product.imageCoverKey,
      publicAssetBaseUrl,
    ),
    images: imageUrls,
    ratings_average: product.ratingsAverage,
    ratings_quantity: product.ratingsQuantity,
    active: product.active,
    created_at: product.createdAt.toISOString(),
    updated_at: product.updatedAt.toISOString(),
  };
}

export function buildPaginationMeta(
  page: number,
  limit: number,
  total: number,
): PaginationMeta {
  return {
    page,
    limit,
    total,
    total_pages: total === 0 ? 0 : Math.ceil(total / limit),
  };
}

function normalizeColors(colors: string[] | undefined): string[] {
  if (!colors) {
    return [];
  }

  return colors.map((c) => c.trim()).filter((c) => c.length > 0);
}

function escapeLikePattern(term: string): string {
  return term
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "\\%")
    .replaceAll("_", "\\_");
}

function validateDiscountPrice(
  price: number,
  priceAfterDiscount: number | null | undefined,
): void {
  if (
    priceAfterDiscount !== undefined &&
    priceAfterDiscount !== null &&
    priceAfterDiscount > price
  ) {
    throw new ValidationAppError("Request validation failed", {
      details: [
        {
          path: "body.price_after_discount",
          message: "price_after_discount cannot exceed price",
        },
      ],
    });
  }
}

const ORDER_BY_CLAUSES = {
  id: [asc(products.id)],
  "-id": [desc(products.id)],
  created_at: [asc(products.createdAt), asc(products.id)],
  "-created_at": [desc(products.createdAt), desc(products.id)],
  price: [asc(products.price), asc(products.id)],
  "-price": [desc(products.price), desc(products.id)],
  title: [asc(products.title), asc(products.id)],
  "-title": [desc(products.title), desc(products.id)],
} as const satisfies Record<ProductSort, readonly SQL[]>;

interface JoinedProductRow {
  product: typeof products.$inferSelect;
  category: {
    id: number;
    name: string;
    slug: string;
  };
}

function mapRowToRecord(row: JoinedProductRow): ProductRecord {
  const p = row.product;
  return {
    id: p.id,
    title: p.title,
    slug: p.slug,
    description: p.description,
    price: p.price,
    priceAfterDiscount: p.priceAfterDiscount ?? null,
    quantity: p.quantity,
    sold: p.sold,
    colors: Array.isArray(p.colors) ? p.colors : [],
    categoryId: p.categoryId,
    category: row.category,
    imageCoverKey: p.imageCoverKey ?? null,
    images: Array.isArray(p.images) ? p.images : [],
    ratingsAverage:
      p.ratingsAverage === null || p.ratingsAverage === undefined
        ? null
        : Number(p.ratingsAverage),
    ratingsQuantity: p.ratingsQuantity,
    active: p.active,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

export class MySqlProductRepository implements ProductRepository {
  constructor(private readonly db: Database) {}

  async list(
    query: ProductListQuery,
  ): Promise<{ items: ProductRecord[]; total: number }> {
    const conditions: SQL[] = [eq(products.active, true)];

    if (query.categoryId !== undefined) {
      conditions.push(eq(products.categoryId, query.categoryId));
    }
    if (query.minPrice !== undefined) {
      conditions.push(gte(products.price, query.minPrice));
    }
    if (query.maxPrice !== undefined) {
      conditions.push(lte(products.price, query.maxPrice));
    }
    const trimmedSearch = query.q?.trim();
    if (trimmedSearch) {
      conditions.push(
        like(products.title, `%${escapeLikePattern(trimmedSearch)}%`),
      );
    }

    const whereClause = and(...conditions);
    const offset = (query.page - 1) * query.limit;
    const orderByClauses = ORDER_BY_CLAUSES[query.sort];

    const [rows, countRows] = await Promise.all([
      this.db
        .select({
          product: products,
          category: {
            id: categories.id,
            name: categories.name,
            slug: categories.slug,
          },
        })
        .from(products)
        .innerJoin(categories, eq(products.categoryId, categories.id))
        .where(whereClause)
        .orderBy(...orderByClauses)
        .limit(query.limit)
        .offset(offset),
      this.db
        .select({ count: sql<number>`COUNT(*)` })
        .from(products)
        .where(whereClause),
    ]);

    return {
      items: rows.map(mapRowToRecord),
      total: Number(countRows[0]?.count ?? 0),
    };
  }

  async findById(
    id: number,
    options: { includeInactive?: boolean } = {},
  ): Promise<ProductRecord | null> {
    const whereClause = options.includeInactive
      ? eq(products.id, id)
      : and(eq(products.id, id), eq(products.active, true));

    const [row] = await this.db
      .select({
        product: products,
        category: {
          id: categories.id,
          name: categories.name,
          slug: categories.slug,
        },
      })
      .from(products)
      .innerJoin(categories, eq(products.categoryId, categories.id))
      .where(whereClause)
      .limit(1);

    return row ? mapRowToRecord(row) : null;
  }

  async create(input: CreateProductInput): Promise<ProductRecord> {
    validateDiscountPrice(input.price, input.priceAfterDiscount);
    const trimmedTitle = input.title.trim();

    const [cat] = await this.db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.id, input.categoryId))
      .limit(1);
    if (!cat) {
      throw new NotFoundAppError("Category not found");
    }

    const slug = await resolveUniqueSlug(
      trimmedTitle,
      async (candidate) => {
        const [match] = await this.db
          .select({ id: products.id })
          .from(products)
          .where(eq(products.slug, candidate))
          .limit(1);
        return match !== undefined;
      },
      220,
    );

    try {
      const [inserted] = await this.db.insert(products).values({
        categoryId: input.categoryId,
        title: trimmedTitle,
        slug,
        description: input.description.trim(),
        price: input.price,
        priceAfterDiscount: input.priceAfterDiscount ?? null,
        quantity: input.quantity,
        sold: 0,
        colors: normalizeColors(input.colors),
        images: [],
        active: input.active ?? true,
      });

      const created = await this.findById(Number(inserted.insertId), {
        includeInactive: true,
      });
      if (!created) {
        throw new Error("Created product could not be loaded");
      }
      return created;
    } catch (error) {
      if (isForeignKeyMissingParentError(error)) {
        throw new NotFoundAppError("Category not found");
      }
      if (isDuplicateKeyError(error)) {
        throw new ConflictError("Product slug already exists");
      }
      throw error;
    }
  }

  async update(id: number, input: UpdateProductInput): Promise<ProductRecord> {
    const existing = await this.findById(id, { includeInactive: true });
    if (!existing) {
      throw new NotFoundAppError("Product not found");
    }

    const nextPrice = input.price ?? existing.price;
    const nextDiscount =
      input.priceAfterDiscount !== undefined
        ? input.priceAfterDiscount
        : existing.priceAfterDiscount;
    validateDiscountPrice(nextPrice, nextDiscount);

    if (
      input.categoryId !== undefined &&
      input.categoryId !== existing.categoryId
    ) {
      const [cat] = await this.db
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.id, input.categoryId))
        .limit(1);
      if (!cat) {
        throw new NotFoundAppError("Category not found");
      }
    }

    const patch: Partial<typeof products.$inferInsert> = {};
    if (input.title !== undefined) {
      const trimmedTitle = input.title.trim();
      patch.title = trimmedTitle;
      if (trimmedTitle !== existing.title) {
        patch.slug = await resolveUniqueSlug(
          trimmedTitle,
          async (candidate) => {
            const [match] = await this.db
              .select({ id: products.id })
              .from(products)
              .where(and(eq(products.slug, candidate), ne(products.id, id)))
              .limit(1);
            return match !== undefined;
          },
          220,
        );
      }
    }
    if (input.description !== undefined) {
      patch.description = input.description.trim();
    }
    if (input.price !== undefined) {
      patch.price = input.price;
    }
    if (input.priceAfterDiscount !== undefined) {
      patch.priceAfterDiscount = input.priceAfterDiscount;
    }
    if (input.quantity !== undefined) {
      patch.quantity = input.quantity;
    }
    if (input.categoryId !== undefined) {
      patch.categoryId = input.categoryId;
    }
    if (input.colors !== undefined) {
      patch.colors = normalizeColors(input.colors);
    }
    if (input.active !== undefined) {
      patch.active = input.active;
    }

    if (Object.keys(patch).length > 0) {
      try {
        await this.db.update(products).set(patch).where(eq(products.id, id));
      } catch (error) {
        if (isForeignKeyMissingParentError(error)) {
          throw new NotFoundAppError("Category not found");
        }
        if (isDuplicateKeyError(error)) {
          throw new ConflictError("Product slug already exists");
        }
        throw error;
      }
    }

    const updated = await this.findById(id, { includeInactive: true });
    if (!updated) {
      throw new NotFoundAppError("Product not found");
    }
    return updated;
  }

  async softDelete(id: number): Promise<void> {
    const existing = await this.findById(id, { includeInactive: true });
    if (!existing) {
      throw new NotFoundAppError("Product not found");
    }

    await this.db
      .update(products)
      .set({ active: false })
      .where(eq(products.id, id));
  }

  async attachImage(
    id: number,
    objectKey: string,
    kind: ProductImageKind,
  ): Promise<ProductRecord> {
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(products)
        .where(eq(products.id, id))
        .for("update");
      if (!row) {
        throw new NotFoundAppError("Product not found");
      }

      if (kind === "cover") {
        await tx
          .update(products)
          .set({ imageCoverKey: objectKey })
          .where(eq(products.id, id));
        return;
      }

      const currentImages = Array.isArray(row.images) ? row.images : [];
      if (currentImages.includes(objectKey)) {
        return;
      }

      if (currentImages.length >= MAX_GALLERY_IMAGES) {
        throw new ValidationAppError("Request validation failed", {
          details: [
            {
              path: "body.kind",
              message: `A product can have at most ${MAX_GALLERY_IMAGES} gallery images`,
            },
          ],
        });
      }

      await tx
        .update(products)
        .set({ images: [...currentImages, objectKey] })
        .where(eq(products.id, id));
    });

    const updated = await this.findById(id, { includeInactive: true });
    if (!updated) {
      throw new NotFoundAppError("Product not found");
    }
    return updated;
  }

  async detachImage(id: number, objectKey: string): Promise<ProductRecord> {
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(products)
        .where(eq(products.id, id))
        .for("update");
      if (!row) {
        throw new NotFoundAppError("Product not found");
      }

      const currentImages = Array.isArray(row.images) ? row.images : [];
      const isCover = row.imageCoverKey === objectKey;
      const inGallery = currentImages.includes(objectKey);

      if (!isCover && !inGallery) {
        throw new NotFoundAppError("Image key not found on product");
      }

      await tx
        .update(products)
        .set({
          imageCoverKey: isCover ? null : row.imageCoverKey,
          images: inGallery
            ? currentImages.filter((key) => key !== objectKey)
            : currentImages,
        })
        .where(eq(products.id, id));
    });

    const updated = await this.findById(id, { includeInactive: true });
    if (!updated) {
      throw new NotFoundAppError("Product not found");
    }
    return updated;
  }
}

export class MemoryProductRepository implements ProductRepository {
  private nextId = 1;
  private readonly items = new Map<number, ProductRecord>();

  constructor(private readonly categoryRepo: CategoryRepository) {}

  hasProductsInCategory(categoryId: number): boolean {
    for (const item of this.items.values()) {
      if (item.categoryId === categoryId) {
        return true;
      }
    }
    return false;
  }

  async list(
    query: ProductListQuery,
  ): Promise<{ items: ProductRecord[]; total: number }> {
    const searchLower = query.q?.trim().toLowerCase();
    const filtered: ProductRecord[] = [];

    for (const item of this.items.values()) {
      if (!item.active) {
        continue;
      }
      if (
        query.categoryId !== undefined &&
        item.categoryId !== query.categoryId
      ) {
        continue;
      }
      if (query.minPrice !== undefined && item.price < query.minPrice) {
        continue;
      }
      if (query.maxPrice !== undefined && item.price > query.maxPrice) {
        continue;
      }
      if (searchLower && !item.title.toLowerCase().includes(searchLower)) {
        continue;
      }

      const liveCat = await this.categoryRepo.findById(item.categoryId);
      filtered.push({
        ...item,
        category: liveCat
          ? { id: liveCat.id, name: liveCat.name, slug: liveCat.slug }
          : item.category,
      });
    }

    const direction = query.sort.startsWith("-") ? -1 : 1;
    const field = query.sort.replace(/^-/, "") as
      | "id"
      | "created_at"
      | "price"
      | "title";

    filtered.sort((a, b) => {
      let cmp = 0;
      if (field === "id") {
        cmp = a.id - b.id;
      } else if (field === "price") {
        cmp = a.price - b.price;
      } else if (field === "title") {
        cmp = a.title.localeCompare(b.title);
      } else {
        cmp = a.createdAt.getTime() - b.createdAt.getTime();
      }
      if (cmp !== 0) {
        return cmp * direction;
      }
      return (a.id - b.id) * direction;
    });

    const total = filtered.length;
    const offset = (query.page - 1) * query.limit;
    return {
      items: filtered.slice(offset, offset + query.limit),
      total,
    };
  }

  async findById(
    id: number,
    options: { includeInactive?: boolean } = {},
  ): Promise<ProductRecord | null> {
    const item = this.items.get(id);
    if (!item || (!options.includeInactive && !item.active)) {
      return null;
    }

    const liveCat = await this.categoryRepo.findById(item.categoryId);
    return {
      ...item,
      category: liveCat
        ? { id: liveCat.id, name: liveCat.name, slug: liveCat.slug }
        : item.category,
    };
  }

  async create(input: CreateProductInput): Promise<ProductRecord> {
    validateDiscountPrice(input.price, input.priceAfterDiscount);

    const category = await this.categoryRepo.findById(input.categoryId);
    if (!category) {
      throw new NotFoundAppError("Category not found");
    }

    const trimmedTitle = input.title.trim();
    const slug = await resolveUniqueSlug(
      trimmedTitle,
      async (candidate) =>
        [...this.items.values()].some((p) => p.slug === candidate),
      220,
    );

    const now = new Date();
    const created: ProductRecord = {
      id: this.nextId++,
      title: trimmedTitle,
      slug,
      description: input.description.trim(),
      price: input.price,
      priceAfterDiscount: input.priceAfterDiscount ?? null,
      quantity: input.quantity,
      sold: 0,
      colors: normalizeColors(input.colors),
      categoryId: category.id,
      category: { id: category.id, name: category.name, slug: category.slug },
      imageCoverKey: null,
      images: [],
      ratingsAverage: null,
      ratingsQuantity: 0,
      active: input.active ?? true,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(created.id, created);
    return created;
  }

  async update(id: number, input: UpdateProductInput): Promise<ProductRecord> {
    const existing = this.items.get(id);
    if (!existing) {
      throw new NotFoundAppError("Product not found");
    }

    const nextPrice = input.price ?? existing.price;
    const nextDiscount =
      input.priceAfterDiscount !== undefined
        ? input.priceAfterDiscount
        : existing.priceAfterDiscount;
    validateDiscountPrice(nextPrice, nextDiscount);

    let nextCategory = existing.category;
    const nextCategoryId = input.categoryId ?? existing.categoryId;
    if (input.categoryId !== undefined) {
      const foundCategory = await this.categoryRepo.findById(input.categoryId);
      if (!foundCategory) {
        throw new NotFoundAppError("Category not found");
      }
      nextCategory = {
        id: foundCategory.id,
        name: foundCategory.name,
        slug: foundCategory.slug,
      };
    }

    let nextTitle = existing.title;
    let nextSlug = existing.slug;
    if (input.title !== undefined) {
      const trimmedTitle = input.title.trim();
      nextTitle = trimmedTitle;
      if (trimmedTitle !== existing.title) {
        nextSlug = await resolveUniqueSlug(
          trimmedTitle,
          async (candidate) =>
            [...this.items.values()].some(
              (p) => p.id !== id && p.slug === candidate,
            ),
          220,
        );
      }
    }

    const updated: ProductRecord = {
      ...existing,
      title: nextTitle,
      slug: nextSlug,
      description:
        input.description !== undefined
          ? input.description.trim()
          : existing.description,
      price: nextPrice,
      priceAfterDiscount: nextDiscount,
      quantity: input.quantity ?? existing.quantity,
      colors:
        input.colors !== undefined
          ? normalizeColors(input.colors)
          : existing.colors,
      categoryId: nextCategoryId,
      category: nextCategory,
      active: input.active ?? existing.active,
      updatedAt: new Date(),
    };
    this.items.set(id, updated);
    return updated;
  }

  async softDelete(id: number): Promise<void> {
    const existing = this.items.get(id);
    if (!existing) {
      throw new NotFoundAppError("Product not found");
    }
    this.items.set(id, { ...existing, active: false, updatedAt: new Date() });
  }

  async attachImage(
    id: number,
    objectKey: string,
    kind: ProductImageKind,
  ): Promise<ProductRecord> {
    const existing = this.items.get(id);
    if (!existing) {
      throw new NotFoundAppError("Product not found");
    }

    if (kind === "cover") {
      const updated = {
        ...existing,
        imageCoverKey: objectKey,
        updatedAt: new Date(),
      };
      this.items.set(id, updated);
      return updated;
    }

    if (existing.images.includes(objectKey)) {
      return existing;
    }

    if (existing.images.length >= MAX_GALLERY_IMAGES) {
      throw new ValidationAppError("Request validation failed", {
        details: [
          {
            path: "body.kind",
            message: `A product can have at most ${MAX_GALLERY_IMAGES} gallery images`,
          },
        ],
      });
    }

    const updated: ProductRecord = {
      ...existing,
      images: [...existing.images, objectKey],
      updatedAt: new Date(),
    };
    this.items.set(id, updated);
    return updated;
  }

  async detachImage(id: number, objectKey: string): Promise<ProductRecord> {
    const existing = this.items.get(id);
    if (!existing) {
      throw new NotFoundAppError("Product not found");
    }

    const isCover = existing.imageCoverKey === objectKey;
    const inGallery = existing.images.includes(objectKey);
    if (!isCover && !inGallery) {
      throw new NotFoundAppError("Image key not found on product");
    }

    const updated: ProductRecord = {
      ...existing,
      imageCoverKey: isCover ? null : existing.imageCoverKey,
      images: inGallery
        ? existing.images.filter((key) => key !== objectKey)
        : existing.images,
      updatedAt: new Date(),
    };
    this.items.set(id, updated);
    return updated;
  }

  adjustStockAndSold(
    id: number,
    quantityDelta: number,
    soldDelta: number,
  ): void {
    const existing = this.items.get(id);
    if (!existing) {
      throw new NotFoundAppError("Product not found");
    }
    const nextQty = existing.quantity + quantityDelta;
    if (nextQty < 0) {
      throw new Error(`Negative stock prevented for product ${id}`);
    }
    this.items.set(id, {
      ...existing,
      quantity: nextQty,
      sold: Math.max(0, existing.sold + soldDelta),
      updatedAt: new Date(),
    });
  }

  updateRatingStats(
    id: number,
    ratingsAverage: number | null,
    ratingsQuantity: number,
  ): void {
    const existing = this.items.get(id);
    if (!existing) {
      return;
    }
    this.items.set(id, {
      ...existing,
      ratingsAverage,
      ratingsQuantity,
      updatedAt: new Date(),
    });
  }
}
