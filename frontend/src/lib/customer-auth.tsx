"use client";

import React, { createContext, useContext, useEffect, useState, useCallback } from "react";

export type CustomerUser = {
  id: string;
  email: string;
  name: string | null;
  phone: string | null;
  status?: string;
  createdAt?: string;
};

export type CustomerOrder = {
  id: string;
  status: string;
  paymentStatus: string;
  totalAmount: number;
  currency: string;
  createdAt: string;
  itemsCount: number;
  items: Array<{
    productSlug: string;
    productTitle: string;
    quantity: number;
    unitPriceAmount: number;
    variantSummary?: string;
  }>;
};

type CustomerAuthContextValue = {
  customer: CustomerUser | null;
  token: string | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  orders: CustomerOrder[];
  login: (email: string, password: string) => Promise<{ success: boolean; error?: string; wishlist?: string[] }>;
  register: (data: { email: string; password: string; name?: string; phone?: string }) => Promise<{ success: boolean; error?: string }>;
  logout: () => void;
  updateProfile: (data: { name?: string; phone?: string }) => Promise<{ success: boolean; error?: string }>;
  changePassword: (data: { currentPassword: string; newPassword: string }) => Promise<{ success: boolean; error?: string }>;
  refreshCustomer: () => Promise<void>;
};

const CUSTOMER_TOKEN_KEY = "seijaku-customer-token";

async function postCustomerJson(
  url: string,
  options: {
    method?: "POST" | "PUT";
    body: unknown;
    token?: string;
    networkError: string;
    fallbackError: string;
  }
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
  let res: Response;
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (options.token) {
      headers.Authorization = `Bearer ${options.token}`;
    }

    res = await fetch(url, {
      method: options.method ?? "POST",
      headers,
      body: JSON.stringify(options.body),
    });
  } catch {
    return { ok: false, error: options.networkError };
  }

  let data: Record<string, unknown> | null = null;
  try {
    const text = await res.text();
    if (text) {
      data = JSON.parse(text) as Record<string, unknown>;
    }
  } catch {
    data = null;
  }

  if (!res.ok) {
    const message =
      typeof data?.error === "string" && data.error.trim()
        ? data.error
        : `${options.fallbackError} (${res.status})`;
    return { ok: false, error: message };
  }

  return { ok: true, data: data ?? {} };
}

const CustomerAuthContext = createContext<CustomerAuthContextValue | null>(null);

export function CustomerAuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem(CUSTOMER_TOKEN_KEY);
    }
    return null;
  });
  const [customer, setCustomer] = useState<CustomerUser | null>(null);
  const [orders, setOrders] = useState<CustomerOrder[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const fetchCurrentCustomer = useCallback(async (authToken: string) => {
    try {
      const res = await fetch("/api/public/customer/auth/me", {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${authToken}`,
        },
      });

      if (!res.ok) {
        if (res.status === 401) {
          localStorage.removeItem(CUSTOMER_TOKEN_KEY);
          setToken(null);
          setCustomer(null);
          setOrders([]);
        }
        return null;
      }

      const data = await res.json();
      setCustomer(data.customer);
      setOrders(data.orders ?? []);
      return data;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    let isMounted = true;

    async function init() {
      if (token) {
        setIsLoading(true);
        await fetchCurrentCustomer(token);
        if (isMounted) setIsLoading(false);
      } else {
        setIsLoading(false);
      }
    }

    init();

    return () => {
      isMounted = false;
    };
  }, [token, fetchCurrentCustomer]);

  const completeAuthSession = async (data: Record<string, unknown>, invalidMessage: string) => {
    const authToken = typeof data.token === "string" ? data.token : "";
    if (!authToken) {
      return { success: false as const, error: invalidMessage };
    }

    localStorage.setItem(CUSTOMER_TOKEN_KEY, authToken);
    setToken(authToken);
    setCustomer((data.customer as CustomerUser) ?? null);
    await fetchCurrentCustomer(authToken);
    return { success: true as const };
  };

  const login = async (email: string, password: string) => {
    const result = await postCustomerJson("/api/public/customer/auth/login", {
      body: { email, password },
      networkError: "Network error occurred during login",
      fallbackError: "Login failed",
    });
    if (!result.ok) {
      return { success: false, error: result.error };
    }

    const session = await completeAuthSession(result.data, "Invalid login response from server");
    if (!session.success) {
      return session;
    }

    return {
      success: true,
      wishlist: Array.isArray(result.data.wishlist) ? (result.data.wishlist as string[]) : [],
    };
  };

  const register = async (input: { email: string; password: string; name?: string; phone?: string }) => {
    const result = await postCustomerJson("/api/public/customer/auth/register", {
      body: input,
      networkError: "Network error occurred during registration",
      fallbackError: "Registration failed",
    });
    if (!result.ok) {
      return { success: false, error: result.error };
    }

    return completeAuthSession(result.data, "Invalid registration response from server");
  };

  const logout = () => {
    localStorage.removeItem(CUSTOMER_TOKEN_KEY);
    setToken(null);
    setCustomer(null);
    setOrders([]);
  };

  const updateProfile = async (data: { name?: string; phone?: string }) => {
    if (!token) return { success: false, error: "Not logged in" };

    const result = await postCustomerJson("/api/public/customer/profile", {
      method: "PUT",
      body: data,
      token,
      networkError: "Network error occurred",
      fallbackError: "Failed to update profile",
    });
    if (!result.ok) {
      return { success: false, error: result.error };
    }

    if (result.data.customer) {
      setCustomer(result.data.customer as CustomerUser);
    }
    return { success: true };
  };

  const changePassword = async (data: { currentPassword: string; newPassword: string }) => {
    if (!token) return { success: false, error: "Not logged in" };

    const result = await postCustomerJson("/api/public/customer/change-password", {
      body: data,
      token,
      networkError: "Network error occurred",
      fallbackError: "Failed to change password",
    });
    if (!result.ok) {
      return { success: false, error: result.error };
    }

    return { success: true };
  };

  const refreshCustomer = async () => {
    if (token) {
      await fetchCurrentCustomer(token);
    }
  };

  return (
    <CustomerAuthContext.Provider
      value={{
        customer,
        token,
        isLoading,
        isAuthenticated: Boolean(customer && token),
        orders,
        login,
        register,
        logout,
        updateProfile,
        changePassword,
        refreshCustomer,
      }}
    >
      {children}
    </CustomerAuthContext.Provider>
  );
}

export function useCustomerAuth() {
  const context = useContext(CustomerAuthContext);
  if (!context) {
    throw new Error("useCustomerAuth must be used within CustomerAuthProvider");
  }
  return context;
}
