import { eq } from "drizzle-orm";
import type { UserRole } from "../auth/jwt";
import type { Database } from "../db";
import { type UserAddress, users } from "../db/schema/auth";
import { ConflictError, NotFoundAppError } from "../errors/app-error";

export interface UserRecord {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  passwordHash: string;
  role: UserRole;
  active: boolean;
  addresses: UserAddress[];
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicUserSummary {
  id: number;
  name: string;
  email: string;
  role: UserRole;
  active: boolean;
  created_at: string;
}

export interface PublicUserProfile extends PublicUserSummary {
  phone: string | null;
  addresses: UserAddress[];
}

export interface CreateCustomerInput {
  name: string;
  email: string;
  phone?: string | null;
  passwordHash: string;
}

export interface UpdateProfileInput {
  name?: string;
  phone?: string | null;
  addresses?: UserAddress[];
}

export interface UserRepository {
  createCustomer(input: CreateCustomerInput): Promise<UserRecord>;
  findByEmail(email: string): Promise<UserRecord | null>;
  findById(userId: number): Promise<UserRecord | null>;
  updateProfile(userId: number, input: UpdateProfileInput): Promise<UserRecord>;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function toPublicUserSummary(user: UserRecord): PublicUserSummary {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    active: user.active,
    created_at: user.createdAt.toISOString(),
  };
}

export function toPublicUserProfile(user: UserRecord): PublicUserProfile {
  return {
    ...toPublicUserSummary(user),
    phone: user.phone,
    addresses: user.addresses,
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const record = error as { code?: unknown; errno?: unknown; cause?: unknown };
  if (record.code === "ER_DUP_ENTRY" || record.errno === 1062) {
    return true;
  }

  if (typeof record.cause === "object" && record.cause !== null) {
    const cause = record.cause as { code?: unknown; errno?: unknown };
    return cause.code === "ER_DUP_ENTRY" || cause.errno === 1062;
  }

  return false;
}

function mapRowToRecord(row: typeof users.$inferSelect): UserRecord {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone ?? null,
    passwordHash: row.passwordHash,
    role: row.role,
    active: row.active,
    addresses: Array.isArray(row.addresses) ? row.addresses : [],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class MySqlUserRepository implements UserRepository {
  constructor(private readonly db: Database) {}

  async createCustomer(input: CreateCustomerInput): Promise<UserRecord> {
    const normalizedEmail = normalizeEmail(input.email);

    try {
      const [inserted] = await this.db.insert(users).values({
        name: input.name.trim(),
        email: normalizedEmail,
        phone: input.phone?.trim() || null,
        passwordHash: input.passwordHash,
        role: "customer",
        active: true,
        addresses: [],
      });
      const userId = Number(inserted.insertId);
      const created = await this.findById(userId);
      if (!created) {
        throw new Error("Created user could not be loaded");
      }
      return created;
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ConflictError("Email is already registered");
      }
      throw error;
    }
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const [row] = await this.db
      .select()
      .from(users)
      .where(eq(users.email, normalizeEmail(email)))
      .limit(1);
    return row ? mapRowToRecord(row) : null;
  }

  async findById(userId: number): Promise<UserRecord | null> {
    const [row] = await this.db
      .select()
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return row ? mapRowToRecord(row) : null;
  }

  async updateProfile(
    userId: number,
    input: UpdateProfileInput,
  ): Promise<UserRecord> {
    const patch: Partial<typeof users.$inferInsert> = {};
    if (input.name !== undefined) {
      patch.name = input.name.trim();
    }
    if (input.phone !== undefined) {
      patch.phone = input.phone === null ? null : input.phone.trim() || null;
    }
    if (input.addresses !== undefined) {
      patch.addresses = input.addresses;
    }

    if (Object.keys(patch).length > 0) {
      await this.db.update(users).set(patch).where(eq(users.id, userId));
    }

    const updated = await this.findById(userId);
    if (!updated) {
      throw new NotFoundAppError("User not found");
    }
    return updated;
  }
}

export class MemoryUserRepository implements UserRepository {
  private nextId = 1;
  private readonly usersById = new Map<number, UserRecord>();

  seedUser(user: Omit<UserRecord, "id"> & { id?: number }): UserRecord {
    const id = user.id ?? this.nextId++;
    if (id >= this.nextId) {
      this.nextId = id + 1;
    }
    const record: UserRecord = {
      ...user,
      id,
      email: normalizeEmail(user.email),
    };
    this.usersById.set(id, record);
    return record;
  }

  async createCustomer(input: CreateCustomerInput): Promise<UserRecord> {
    const normalizedEmail = normalizeEmail(input.email);
    for (const existing of this.usersById.values()) {
      if (existing.email === normalizedEmail) {
        throw new ConflictError("Email is already registered");
      }
    }

    const now = new Date();
    const record: UserRecord = {
      id: this.nextId++,
      name: input.name.trim(),
      email: normalizedEmail,
      phone: input.phone?.trim() || null,
      passwordHash: input.passwordHash,
      role: "customer",
      active: true,
      addresses: [],
      createdAt: now,
      updatedAt: now,
    };
    this.usersById.set(record.id, record);
    return record;
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const normalizedEmail = normalizeEmail(email);
    for (const user of this.usersById.values()) {
      if (user.email === normalizedEmail) {
        return user;
      }
    }
    return null;
  }

  async findById(userId: number): Promise<UserRecord | null> {
    return this.usersById.get(userId) ?? null;
  }

  async updateProfile(
    userId: number,
    input: UpdateProfileInput,
  ): Promise<UserRecord> {
    const existing = this.usersById.get(userId);
    if (!existing) {
      throw new NotFoundAppError("User not found");
    }

    const updated: UserRecord = {
      ...existing,
      name: input.name !== undefined ? input.name.trim() : existing.name,
      phone:
        input.phone !== undefined
          ? input.phone === null
            ? null
            : input.phone.trim() || null
          : existing.phone,
      addresses:
        input.addresses !== undefined ? input.addresses : existing.addresses,
      updatedAt: new Date(),
    };
    this.usersById.set(userId, updated);
    return updated;
  }
}
