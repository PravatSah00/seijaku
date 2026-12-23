import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";

import { prisma } from "../prisma.js";
import { HttpError } from "../../utils/http.js";

/**
 * Serialize changes to a customer's cart, and commit the activity timestamp
 * and new cycle together with the cart rows. A no-op does not restart the clock.
 */
export async function mutateCustomerCart(
    customerId: string,
    mutate: (tx: Prisma.TransactionClient) => Promise<boolean>,
): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const customer = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "Customer" WHERE "id" = ${customerId} FOR UPDATE
        `;

        if (!customer.length) {
            throw new HttpError(404, "Customer not found");
        }

        if (await mutate(tx)) {
            await tx.customer.update({
                where: { id: customerId },
                data: {
                    cartActivityAt: new Date(),
                    cartCycleId: randomUUID(),
                },
            });
        }
    }, { timeout: 15000 });
}
