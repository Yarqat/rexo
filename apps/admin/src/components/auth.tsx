"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { ApiError, toApiError } from "@/lib/api/client";
import type { Me } from "@/lib/api/types";

export type AuthState =
  | { status: "loading" }
  /** The server has no owner yet: the setup wizard must run first. */
  | { status: "needs-setup" }
  | { status: "signed-out" }
  | { status: "signed-in"; me: Me }
  /** The API could not be reached or answered with an unexpected error. */
  | { status: "error"; error: ApiError };

interface AuthContextValue {
  state: AuthState;
  /** Asks the API again who is signed in. Resolves to the new state. */
  refresh: () => Promise<AuthState>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

async function resolveAuth(): Promise<AuthState> {
  try {
    const setup = await api.setup.status();
    if (setup.needsSetup) return { status: "needs-setup" };
    const me = await api.auth.me();
    return { status: "signed-in", me };
  } catch (caught) {
    const error = toApiError(caught);
    if (error.isUnauthorized) return { status: "signed-out" };
    return { status: "error", error };
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: "loading" });

  const refresh = useCallback(async () => {
    const next = await resolveAuth();
    setState(next);
    return next;
  }, []);

  useEffect(() => {
    let live = true;
    resolveAuth().then((next) => {
      if (live) setState(next);
    });
    // Any call that comes back 401 means the session ended somewhere else
    // (expired, or signed out in another tab).
    api.http.setUnauthorizedHandler(() => setState({ status: "signed-out" }));
    return () => {
      live = false;
      api.http.setUnauthorizedHandler(undefined);
    };
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api.auth.logout();
    } catch (caught) {
      // Already signed out is the outcome we wanted; anything else is a real failure.
      if (!toApiError(caught).isUnauthorized) throw caught;
    }
    setState({ status: "signed-out" });
  }, []);

  const value = useMemo(() => ({ state, refresh, signOut }), [state, refresh, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}

/** The signed-in administrator. Only call beneath the console layout, which guarantees one. */
export function useMe(): Me {
  const { state } = useAuth();
  if (state.status !== "signed-in") throw new Error("useMe needs a signed-in administrator");
  return state.me;
}
