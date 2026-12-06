import { and, asc, eq, ne } from "drizzle-orm";
import type { Database } from "../db";
import { isDuplicateKeyError, isForeignKeyReferencedError } from "../db/errors";
import { categories } from "../db/schema/catalog";
import { ConflictError, NotFoundAppError } from "../errors/app-error";
import { resolvePublicAssetUrl } from "../media/url";
import { resolveUniqueSlug } from "./slug";

export interface CategoryRecord {
  id: number;
  name: string;
  slug: string;
  imageKey: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicCategory {
  id: number;
  name: string;
  slug: string;
  image_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateCategoryInput {
  name: string;
  imageKey?: string | null;
}

export interface UpdateCategoryInput {
  name?: string;
  imageKey?: string | null;
}

export interface CategoryRepository {
  list(): Promise<CategoryRecord[]>;
  findById(id: number): Promise<CategoryRecord | null>;
  create(input: CreateCategoryInput): Promise<CategoryRecord>;
  update(id: number, input: UpdateCategoryInput): Promise<CategoryRecord>;
  delete(id: number): Promise<void>;
}

export function toPublicCategory(
  category: CategoryRecord,
  publicAssetBaseUrl: string,
): PublicCategory {
  return {
    id: category.id,
    name: category.name,
    slug: category.slug,
    image_url: resolvePublicAssetUrl(category.imageKey, publicAssetBaseUrl),
    created_at: category.createdAt.toISOString(),
    updated_at: category.updatedAt.toISOString(),
  };
}

function mapRowToRecord(row: typeof categories.$inferSelect): CategoryRecord {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    imageKey: row.imageKey ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class MySqlCategoryRepository implements CategoryRepository {
  constructor(private readonly db: Database) {}

  async list(): Promise<CategoryRecord[]> {
    const rows = await this.db
      .select()
      .from(categories)
      .orderBy(asc(categories.id));
    return rows.map(mapRowToRecord);
  }

  async findById(id: number): Promise<CategoryRecord | null> {
    const [row] = await this.db
      .select()
      .from(categories)
      .where(eq(categories.id, id))
      .limit(1);
    return row ? mapRowToRecord(row) : null;
  }

  async create(input: CreateCategoryInput): Promise<CategoryRecord> {
    const trimmedName = input.name.trim();
    const slug = await resolveUniqueSlug(trimmedName, async (candidate) => {
      const [match] = await this.db
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.slug, candidate))
        .limit(1);
      return match !== undefined;
    });

    try {
      const [inserted] = await this.db.insert(categories).values({
        name: trimmedName,
        slug,
        imageKey: input.imageKey?.trim() || null,
      });
      const created = await this.findById(Number(inserted.insertId));
      if (!created) {
        throw new Error("Created category could not be loaded");
      }
      return created;
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ConflictError("Category name or slug already exists");
      }
      throw error;
    }
  }

  async update(
    id: number,
    input: UpdateCategoryInput,
  ): Promise<CategoryRecord> {
    const existing = await this.findById(id);
    if (!existing) {
      throw new NotFoundAppError("Category not found");
    }

    const patch: Partial<typeof categories.$inferInsert> = {};
    if (input.name !== undefined) {
      const trimmedName = input.name.trim();
      patch.name = trimmedName;
      if (trimmedName !== existing.name) {
        patch.slug = await resolveUniqueSlug(trimmedName, async (candidate) => {
          const [match] = await this.db
            .select({ id: categories.id })
            .from(categories)
            .where(and(eq(categories.slug, candidate), ne(categories.id, id)))
            .limit(1);
          return match !== undefined;
        });
      }
    }

    if (input.imageKey !== undefined) {
      patch.imageKey =
        input.imageKey === null ? null : input.imageKey.trim() || null;
    }

    if (Object.keys(patch).length > 0) {
      try {
        await this.db
          .update(categories)
          .set(patch)
          .where(eq(categories.id, id));
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw new ConflictError("Category name or slug already exists");
        }
        throw error;
      }
    }

    const updated = await this.findById(id);
    if (!updated) {
      throw new NotFoundAppError("Category not found");
    }
    return updated;
  }

  async delete(id: number): Promise<void> {
    const existing = await this.findById(id);
    if (!existing) {
      throw new NotFoundAppError("Category not found");
    }

    try {
      await this.db.delete(categories).where(eq(categories.id, id));
    } catch (error) {
      if (isForeignKeyReferencedError(error)) {
        throw new ConflictError(
          "Category cannot be deleted while referenced by products",
        );
      }
      throw error;
    }
  }
}

export class MemoryCategoryRepository implements CategoryRepository {
  private nextId = 1;
  private readonly items = new Map<number, CategoryRecord>();

  constructor(
    private readonly hasReferencingProducts: (
      categoryId: number,
    ) => boolean = () => false,
  ) {}

  seed(record: Omit<CategoryRecord, "id"> & { id?: number }): CategoryRecord {
    const id = record.id ?? this.nextId++;
    if (id >= this.nextId) {
      this.nextId = id + 1;
    }
    const item = { ...record, id };
    this.items.set(id, item);
    return item;
  }

  async list(): Promise<CategoryRecord[]> {
    return [...this.items.values()].sort((a, b) => a.id - b.id);
  }

  async findById(id: number): Promise<CategoryRecord | null> {
    return this.items.get(id) ?? null;
  }

  async create(input: CreateCategoryInput): Promise<CategoryRecord> {
    const trimmedName = input.name.trim();
    const normalizedName = trimmedName.toLowerCase();
    for (const existing of this.items.values()) {
      if (existing.name.toLowerCase() === normalizedName) {
        throw new ConflictError("Category name or slug already exists");
      }
    }

    const slug = await resolveUniqueSlug(trimmedName, async (candidate) =>
      [...this.items.values()].some((item) => item.slug === candidate),
    );

    const now = new Date();
    const created: CategoryRecord = {
      id: this.nextId++,
      name: trimmedName,
      slug,
      imageKey: input.imageKey?.trim() || null,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(created.id, created);
    return created;
  }

  async update(
    id: number,
    input: UpdateCategoryInput,
  ): Promise<CategoryRecord> {
    const existing = this.items.get(id);
    if (!existing) {
      throw new NotFoundAppError("Category not found");
    }

    let nextName = existing.name;
    let nextSlug = existing.slug;
    if (input.name !== undefined) {
      const trimmedName = input.name.trim();
      const normalizedName = trimmedName.toLowerCase();
      for (const other of this.items.values()) {
        if (other.id !== id && other.name.toLowerCase() === normalizedName) {
          throw new ConflictError("Category name or slug already exists");
        }
      }
      nextName = trimmedName;
      if (trimmedName !== existing.name) {
        nextSlug = await resolveUniqueSlug(trimmedName, async (candidate) =>
          [...this.items.values()].some(
            (item) => item.id !== id && item.slug === candidate,
          ),
        );
      }
    }

    const nextImageKey =
      input.imageKey !== undefined
        ? input.imageKey === null
          ? null
          : input.imageKey.trim() || null
        : existing.imageKey;

    const updated: CategoryRecord = {
      ...existing,
      name: nextName,
      slug: nextSlug,
      imageKey: nextImageKey,
      updatedAt: new Date(),
    };
    this.items.set(id, updated);
    return updated;
  }

  async delete(id: number): Promise<void> {
    if (!this.items.has(id)) {
      throw new NotFoundAppError("Category not found");
    }

    if (this.hasReferencingProducts(id)) {
      throw new ConflictError(
        "Category cannot be deleted while referenced by products",
      );
    }

    this.items.delete(id);
  }
}
