import { randomUUID } from "node:crypto";
import cron from "node-cron";
import {
    AbandonedCartNotificationType,
    CustomerStatus,
    NotificationChannel,
    NotificationStatus,
    PaymentStatus,
    ProductStatus,
    ProductWorkflowStatus,
    type Prisma,
} from "@prisma/client";

import { prisma } from "../prisma.js";
import { sendAbandonedCartEmail } from "../email/notifire.js";
import { buildAbandonedCartParams } from "../email/builders/abandonedCart.js";
import {
    abandonmentCutoff,
    reminderDueAt,
    toLineTotalPaise,
    hasAvailableSelectedOptions,
    isConfirmedRejection,
} from "../cart/reminder-policy.js";
import { formatINR } from "../../utils/currency.js";
import { env } from "../../config.js";

export type AbandonedCartDb = Pick<typeof prisma, "customer" | "orderRequest" | "cartAbandonedNotification">;

const REMINDER_TYPE = AbandonedCartNotificationType.REMINDER_1;
const LOG = "[AbandonedCart]";
const PAGE_SIZE = 100;
const SELLABLE_STATUSES = [ProductStatus.IN_STOCK, ProductStatus.LIMITED_EDITION];

const eligibleCustomerWhere = (cutoff: Date): Prisma.CustomerWhereInput => ({
    status: CustomerStatus.ACTIVE,
    cartActivityAt: { lte: cutoff },
    cartCycleId: { not: null },
    cartItems: { some: {} },
    ...(env.ABANDONED_CART_TEST_EMAIL ? {
        email: { equals: env.ABANDONED_CART_TEST_EMAIL, mode: "insensitive" },
    } : {}),
});

function safeErrorMessage(error: unknown): string {
    // Store a bounded diagnostic, not the request body or credentials.
    return (error instanceof Error ? error.message : String(error)).slice(0, 1000);
}

/**
 * Read the current cart, not an old scheduler snapshot. If it was changed,
 * cleared, is no longer eligible or has a matching completed purchase, skip.
 */
async function getEligibleCart(db: AbandonedCartDb, customerId: string, cycleId: string, cutoff: Date) {
    const customer = await db.customer.findFirst({
        where: { ...eligibleCustomerWhere(cutoff), id: customerId, cartCycleId: cycleId },
        select: {
            id: true,
            name: true,
            email: true,
            cartActivityAt: true,
            cartItems: {
                where: {
                    quantity: { gt: 0 },
                    product: {
                        workflowStatus: ProductWorkflowStatus.PUBLISHED,
                        status: { in: SELLABLE_STATUSES },
                        currency: "INR",
                        priceAmount: { gt: 0 },
                    },
                },
                include: {
                    product: {
                        include: { primaryImage: true, options: { include: { values: true } } },
                    },
                },
                orderBy: { createdAt: "asc" },
            },
        },
    });

    if (!customer?.cartActivityAt) return null;

    const items = customer.cartItems.filter((item) =>
        hasAvailableSelectedOptions(item.product.options, item.selectedOptions, item.quantity),
    );
    if (!items.length) return null;

    // Checkout does not reliably set OrderRequest.customerId. Match customer
    // ID OR email and product ID. Using updatedAt is deliberately conservative:
    // a recent change to an older paid order can suppress a reminder as well.
    const completedOrder = await db.orderRequest.findFirst({
        where: {
            OR: [
                { customerId },
                { email: { equals: customer.email, mode: "insensitive" } },
            ],
            paymentStatus: { in: [PaymentStatus.PAID, PaymentStatus.REFUNDED] },
            updatedAt: { gte: customer.cartActivityAt },
            items: { some: { productId: { in: items.map((item) => item.productId) } } },
        },
        select: { id: true },
    });

    if (completedOrder) return null;
    return { customer, items, activityAt: customer.cartActivityAt };
}

async function processCustomer(
    customerId: string,
    cycleId: string,
    cutoff: Date,
    sendEmail: typeof sendAbandonedCartEmail,
    db: AbandonedCartDb,
): Promise<void> {
    // Check history first so previously processed customers don't cause expensive cart reads.
    const uniqueKey = { customerId, cartCycleId: cycleId, type: REMINDER_TYPE };
    const existing = await db.cartAbandonedNotification.findUnique({
        where: { customerId_cartCycleId_type: uniqueKey },
    });
    
    const now = new Date();
    console.log(existing);
    if (existing && (
        (existing.status !== NotificationStatus.PENDING && existing.status !== NotificationStatus.FAILED)
        || existing.claimToken !== null
        || existing.attemptCount >= env.ABANDONED_CART_MAX_ATTEMPTS
        || existing.scheduledAt > now
    )) return;

    console.log("hello");

    const eligible = await getEligibleCart(db, customerId, cycleId, cutoff);
    if (!eligible) return;

    // The unique index guarantees one history row per reminder/cycle.
    const notification = existing ?? await db.cartAbandonedNotification.upsert({
        where: { customerId_cartCycleId_type: uniqueKey },
        create: {
            ...uniqueKey,
            channel: NotificationChannel.EMAIL,
            status: NotificationStatus.PENDING,
            scheduledAt: reminderDueAt(eligible.activityAt, env.ABANDON_AFTER_HOURS),
        },
        update: {},
    });

    const claimToken = randomUUID();
    // Atomic conditional update: only one worker (even across instances) wins.
    const claim = await db.cartAbandonedNotification.updateMany({
        where: {
            id: notification.id,
            status: { in: [NotificationStatus.PENDING, NotificationStatus.FAILED] },
            claimToken: null,
            scheduledAt: { lte: new Date() },
            attemptCount: { lt: env.ABANDONED_CART_MAX_ATTEMPTS },
        },
        data: { claimToken, claimedAt: new Date() },
    });
    if (claim.count !== 1) return;

    const owned = { id: notification.id, claimToken };
    const release = () => db.cartAbandonedNotification.updateMany({
        where: owned,
        data: { claimToken: null, claimedAt: null },
    });

    let email: { to: { email: string; name: string }; params: Record<string, unknown> };
    try {
        // Recheck after winning the claim; the cart/payment could have changed.
        const current = await getEligibleCart(db, customerId, cycleId, cutoff);
        if (!current) {
            await release();
            return;
        }

        const baseUrl = (env.PUBLIC_BASE_URL ?? "https://seijaku.in").replace(/\/+$/, "");
        const subtotalPaise = current.items.reduce(
            (total, item) => total + toLineTotalPaise(item.product.priceAmount, item.quantity),
            0,
        );
        const name = current.customer.name?.trim() || "there";

        email = {
            to: { email: current.customer.email, name },
            params: buildAbandonedCartParams({
                customerName: name,
                customerEmail: current.customer.email,
                items: current.items.map((item) => ({
                    name: item.variantLabel ? `${item.product.title} — ${item.variantLabel}` : item.product.title,
                    sku: item.product.slug,
                    imageUrl: item.product.primaryImage?.url ?? null,
                    quantity: item.quantity,
                    lineTotal: formatINR(toLineTotalPaise(item.product.priceAmount, item.quantity)),
                })),
                subtotal: formatINR(subtotalPaise),
                discount: formatINR(0),
                cartUrl: `${baseUrl}/cart`,
                shopUrl: `${baseUrl}/shop`,
            }),
        };

        // Count attempts before calling the provider. A process crash leaves a
        // claimed row for manual reconciliation instead of automatically resending.
        const counted = await db.cartAbandonedNotification.updateMany({
            where: owned,
            data: {
                attemptCount: { increment: 1 },
                lastAttemptAt: new Date(),
                status: NotificationStatus.PENDING,
                errorMessage: null,
            },
        });
        if (counted.count !== 1) return;
    } catch (error) {
        // We have not called Brevo yet, so releasing this claim is safe.
        await release();
        throw error;
    }

    let result: Awaited<ReturnType<typeof sendAbandonedCartEmail>>;
    try {
        result = await sendEmail(email.to, email.params);
    } catch (error) {
        const retryable = isConfirmedRejection(error);
        // A confirmed rejection can be retried. An unknown delivery outcome
        // retains the claim until an operator checks Brevo's transactional logs.
        await db.cartAbandonedNotification.updateMany({
            where: owned,
            data: {
                status: NotificationStatus.FAILED,
                errorMessage: (retryable ? "" : "Delivery uncertain; verify Brevo logs before retry. ")
                    + safeErrorMessage(error),
                ...(retryable ? {
                    claimToken: null,
                    claimedAt: null,
                    scheduledAt: new Date(Date.now() + env.ABANDONED_CART_RETRY_MINUTES * 60 * 1000),
                } : {}),
            },
        });
        console.error(LOG, "Send failed", { customerId, notificationId: notification.id, retryable });
        return;
    }

    // Do not release/retry the claim if this database write fails after Brevo
    // accepted the email. A retained claim is intentionally not auto-recovered.
    await db.cartAbandonedNotification.updateMany({
        where: owned,
        data: {
            status: NotificationStatus.SENT,
            sentAt: new Date(),
            providerMessageId: result.messageId,
            claimToken: null,
            claimedAt: null,
            errorMessage: null,
        },
    });
    console.log(LOG, "Reminder accepted by Brevo", { customerId, notificationId: notification.id });
}

/** Process all eligible customers in pages (never split one cart into batches of items). */
export async function processAbandonedCart(
    sendEmail: typeof sendAbandonedCartEmail = sendAbandonedCartEmail,
    db: AbandonedCartDb = prisma,
): Promise<void> {

    const cutoff = abandonmentCutoff(new Date(), env.ABANDON_AFTER_HOURS);
    let afterId: string | undefined;

    for (;;) {
        const customers: Array<{ id: string; cartCycleId: string | null }> = await db.customer.findMany({
            where: { ...eligibleCustomerWhere(cutoff), ...(afterId ? { id: { gt: afterId } } : {}) },
            select: { id: true, cartCycleId: true },
            orderBy: { id: "asc" },
            take: PAGE_SIZE,
        });

        
        if (!customers.length) break;
        
        for (const customer of customers) {
            if (!customer.cartCycleId) continue;
            try {
                await processCustomer(customer.id, customer.cartCycleId, cutoff, sendEmail, db);
            } catch (error) {
                console.error(LOG, "Customer processing failed", {
                    customerId: customer.id,
                    error: safeErrorMessage(error),
                });
            }
        }

        afterId = customers[customers.length - 1].id;
        if (customers.length < PAGE_SIZE) break;
    }
}

let running = false;

async function runAbandonedCartJob(): Promise<void> {
    if (running) return;
    running = true;
    try {
        console.log(LOG, "Running cart reminder job");
        await processAbandonedCart();
        console.log(LOG, "Job complete");
    } catch (error) {
        console.error(LOG, "Job failed", safeErrorMessage(error));
    } finally {
        running = false;
    }
}

let started = false;

/** Start explicitly after the HTTP server is listening; imports are safe for tests. */
export function startAbandonedCartScheduler(): void {

    if (started) return;
    
    if (!cron.validate(env.ABANDONED_CART_CRON)) {
        throw new Error("Invalid ABANDONED_CART_CRON");
    }

    if (!Number.isInteger(env.BREVO_TPL_ABANDONED_CART) || env.BREVO_TPL_ABANDONED_CART <= 0) {
        throw new Error("BREVO_TPL_ABANDONED_CART must be a positive template ID");
    }
    
    started = true;
    cron.schedule(env.ABANDONED_CART_CRON, runAbandonedCartJob, { noOverlap: true });
    
    setTimeout(() => { void runAbandonedCartJob(); }, 0);
}
