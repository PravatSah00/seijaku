/** Small pure functions shared by the scheduler, email builder and tests. */
export function abandonmentCutoff(now: Date, hours: number): Date {
    return new Date(now.getTime() - hours * 60 * 60 * 1000);
}

export function reminderDueAt(activityAt: Date, hours: number): Date {
    return new Date(activityAt.getTime() + hours * 60 * 60 * 1000);
}

export function toLineTotalPaise(unitPriceRupees: number, quantity: number): number {
    return unitPriceRupees * quantity * 100;
}

export function resolveProductImage(imageUrl: string | null | undefined, mediaBaseUrl: string): string {
    const fallback = "https://placehold.co/600x400/png";
    if (!imageUrl) return fallback;
    try {
        const url = new URL(imageUrl, mediaBaseUrl.replace(/\/+$/, "") + "/");
        return url.protocol === "https:" || url.protocol === "http:" ? url.href : fallback;
    } catch {
        return fallback;
    }
}

/**
 * A definite provider rejection can be retried. Timeouts, transport failures
 * and 5xx replies may mean the provider accepted the message already.
 */
export function isConfirmedRejection(error: unknown): boolean {
    if (typeof error !== "object" || error === null) return false;
    const e = error as { statusCode?: unknown; status?: unknown; response?: { status?: unknown } };
    const status = e.statusCode ?? e.status ?? e.response?.status;
    return typeof status === "number" && status >= 400 && status < 500
        && status !== 408 && status !== 409;
}

type StockOption = {
    code: string;
    label: string;
    values: Array<{ value: string; label: string; isActive: boolean; stock: number }>;
};

/** Match the existing checkout's option code/label convention. Gift metadata is not an option. */
export function hasAvailableSelectedOptions(
    options: StockOption[],
    selectedOptions: unknown,
    quantity: number,
): boolean {
    if (!selectedOptions || typeof selectedOptions !== "object" || Array.isArray(selectedOptions)) return true;
    return Object.entries(selectedOptions).every(([key, value]) => {
        const option = options.find((o) => o.code === key || o.label === key);
        if (!option) return true;
        const choice = option.values.find((v) => v.value === value || v.label === value);
        return Boolean(choice && choice.isActive && choice.stock >= quantity);
    });
}
