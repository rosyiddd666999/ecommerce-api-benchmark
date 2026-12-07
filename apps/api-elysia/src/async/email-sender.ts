import type { Job } from "bullmq";
import { eq } from "drizzle-orm";
import nodemailer, { type SendMailOptions, type Transporter } from "nodemailer";
import type { OutboxTopic } from "../commerce/outbox";
import type { AppConfig } from "../config/env";
import type { Database } from "../db";
import { users } from "../db/schema/auth";
import { orders } from "../db/schema/commerce";
import type { AppLogger } from "../logging/logger";
import type { EmailOutboxJobData } from "./queues";

export interface EmailOrderContext {
  orderId: number;
  customerEmail: string;
  customerName: string;
  total: number;
  subtotal?: number;
  discount?: number;
  tax?: number;
  shippingPrice?: number;
  reason?: string;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const idrFormatter = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 0,
});

export function formatIdr(amount: number): string {
  return idrFormatter.format(amount);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Create a Nodemailer SMTP transporter configured from validated AppConfig.
 */
export function createSmtpTransporter(
  emailConfig: AppConfig["email"],
): Transporter {
  const hasAuth = emailConfig.smtpUser.trim().length > 0;
  return nodemailer.createTransport({
    host: emailConfig.smtpHost,
    port: emailConfig.smtpPort,
    secure: emailConfig.smtpPort === 465,
    auth: hasAuth
      ? {
          user: emailConfig.smtpUser,
          pass: emailConfig.smtpPassword,
        }
      : undefined,
  });
}

function describeCancellationReason(reason?: string): string {
  if (!reason) {
    return "Your order has been cancelled.";
  }
  switch (reason) {
    case "payment_session_init_failed":
      return "Your order was cancelled because payment initialization failed.";
    case "expired_unpaid":
      return "Your order expired automatically because payment was not completed within 24 hours.";
    default:
      return "Your order has been cancelled upon request.";
  }
}

/**
 * Render subject, plain-text, and HTML bodies for each supported outbox email topic.
 */
export function renderOutboxEmail(
  topic: OutboxTopic,
  context: EmailOrderContext,
): RenderedEmail {
  const orderRef = `#${context.orderId}`;
  const formattedTotal = formatIdr(context.total);
  const safeName = escapeHtml(context.customerName);

  switch (topic) {
    case "email.order_created": {
      const subject = `Order ${orderRef} received - awaiting payment`;
      const text = [
        `Hi ${context.customerName},`,
        "",
        `We received your order ${orderRef} totaling ${formattedTotal}.`,
        "Please complete payment to proceed with fulfillment.",
      ].join("\n");
      const html = `<p>Hi ${safeName},</p><p>We received your order <strong>${orderRef}</strong> totaling <strong>${escapeHtml(formattedTotal)}</strong>.</p><p>Please complete payment to proceed with fulfillment.</p>`;
      return { subject, text, html };
    }

    case "email.order_paid": {
      const subject = `Payment confirmed for Order ${orderRef}`;
      const text = [
        `Hi ${context.customerName},`,
        "",
        `Your payment of ${formattedTotal} for order ${orderRef} has been confirmed.`,
        "We are preparing your items for shipment.",
      ].join("\n");
      const html = `<p>Hi ${safeName},</p><p>Your payment of <strong>${escapeHtml(formattedTotal)}</strong> for order <strong>${orderRef}</strong> has been confirmed.</p><p>We are preparing your items for shipment.</p>`;
      return { subject, text, html };
    }

    case "email.payment_failed": {
      const subject = `Payment failed for Order ${orderRef}`;
      const text = [
        `Hi ${context.customerName},`,
        "",
        `Your payment attempt of ${formattedTotal} for order ${orderRef} could not be processed.`,
        "Please retry checkout if you still wish to complete this purchase.",
      ].join("\n");
      const html = `<p>Hi ${safeName},</p><p>Your payment attempt of <strong>${escapeHtml(formattedTotal)}</strong> for order <strong>${orderRef}</strong> could not be processed.</p><p>Please retry checkout if you still wish to complete this purchase.</p>`;
      return { subject, text, html };
    }

    case "email.order_cancelled": {
      const reasonLine = describeCancellationReason(context.reason);
      const subject = `Order ${orderRef} cancelled`;
      const text = [
        `Hi ${context.customerName},`,
        "",
        reasonLine,
        `Order ${orderRef} (${formattedTotal}) is now closed.`,
      ].join("\n");
      const html = `<p>Hi ${safeName},</p><p>${escapeHtml(reasonLine)}</p><p>Order <strong>${orderRef}</strong> (${escapeHtml(formattedTotal)}) is now closed.</p>`;
      return { subject, text, html };
    }

    case "email.order_refunded": {
      const subject = `Refund issued for Order ${orderRef}`;
      const text = [
        `Hi ${context.customerName},`,
        "",
        `A refund of ${formattedTotal} has been issued for order ${orderRef}.`,
      ].join("\n");
      const html = `<p>Hi ${safeName},</p><p>A refund of <strong>${escapeHtml(formattedTotal)}</strong> has been issued for order <strong>${orderRef}</strong>.</p>`;
      return { subject, text, html };
    }
  }
}

function parsePositiveOrderId(payload: Record<string, unknown>): number {
  const rawOrderId = payload.order_id;
  if (
    typeof rawOrderId !== "number" ||
    !Number.isSafeInteger(rawOrderId) ||
    rawOrderId <= 0
  ) {
    throw new Error("Outbox email payload is missing a valid numeric order_id");
  }
  return rawOrderId;
}

/**
 * Load recipient and order summary fields needed for email rendering from MySQL.
 */
export async function loadEmailOrderContext(
  db: Database,
  payload: Record<string, unknown>,
): Promise<EmailOrderContext> {
  const orderId = parsePositiveOrderId(payload);

  const [row] = await db
    .select({
      orderId: orders.id,
      total: orders.total,
      subtotal: orders.subtotal,
      discount: orders.discount,
      tax: orders.tax,
      shippingPrice: orders.shippingPrice,
      customerEmail: users.email,
      customerName: users.name,
    })
    .from(orders)
    .innerJoin(users, eq(orders.userId, users.id))
    .where(eq(orders.id, orderId))
    .limit(1);

  if (!row) {
    throw new Error(`Order ${orderId} not found for outbox email delivery`);
  }

  return {
    orderId: row.orderId,
    customerEmail: row.customerEmail,
    customerName: row.customerName,
    total: row.total,
    subtotal: row.subtotal,
    discount: row.discount,
    tax: row.tax,
    shippingPrice: row.shippingPrice,
    reason:
      typeof payload.reason === "string" && payload.reason.length > 0
        ? payload.reason
        : undefined,
  };
}

export interface EmailSenderTransport {
  sendMail(mailOptions: SendMailOptions): Promise<{ messageId?: string }>;
}

export interface OutboxEmailProcessorOptions {
  db?: Database;
  loadOrderContext?: (
    payload: Record<string, unknown>,
  ) => Promise<EmailOrderContext>;
  transporter: EmailSenderTransport;
  from: string;
  logger: AppLogger;
}

/**
 * Build the BullMQ email job handler rendering templates and sending mail via SMTP.
 */
export function createOutboxEmailProcessor(
  options: OutboxEmailProcessorOptions,
): (job: Job<EmailOutboxJobData>) => Promise<{ messageId: string }> {
  const loadContext =
    options.loadOrderContext ??
    ((payload) => {
      if (!options.db) {
        throw new Error(
          "createOutboxEmailProcessor requires db or loadOrderContext",
        );
      }
      return loadEmailOrderContext(options.db, payload);
    });

  return async (job: Job<EmailOutboxJobData>) => {
    const context = await loadContext(job.data.payload);
    const rendered = renderOutboxEmail(job.data.topic, context);

    const info = await options.transporter.sendMail({
      from: options.from,
      to: context.customerEmail,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
    });

    options.logger.info(
      {
        job_id: job.id,
        outbox_id: job.data.outboxId,
        topic: job.data.topic,
        order_id: context.orderId,
        message_id: info.messageId,
      },
      "Transactional outbox email delivered",
    );

    return {
      messageId: info.messageId ?? "",
    };
  };
}
