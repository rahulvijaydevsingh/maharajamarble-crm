import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { User, Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { clearUserLocalNotificationKeys, keepSameProfile, keepSameSession, keepSameUser } from "@/lib/stableAuthState";

type AppRole = "super_admin" | "admin" | "manager" | "sales_user" | "sales_viewer" | "field_agent";

interface Profile {
  id: string;
  email: string | null;
  full_name: string | null;
  avatar_url: string | null;
  phone: string | null;
  is_active: boolean;
}

interface AuthContextType {
  user: User | null;
  session: Session | null;
  profile: Profile | null;
  role: AppRole | null;
  roleResolved: boolean;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<{ error: Error | null }>;
  signUp: (email: string, password: string, fullName?: string) => Promise<{ error: Error | null }>;
  signOut: () => Promise<void>;
  hasRole: (role: AppRole) => boolean;
  isAdmin: () => boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [role, setRole] = useState<AppRole | null>(null);
  const [roleResolved, setRoleResolved] = useState(false);
  const [loading, setLoading] = useState(true);
  /** Mirrors the resolved `user` state so auth events can compare references without touching React internals. */
  const userRef = useRef<User | null>(null);

  const fetchUserData = async (userId: string) => {
    try {
      const { data: profileData } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", userId)
        .single();

      if (profileData) {
        const nextProfile: Profile = {
          id: profileData.id,
          email: profileData.email,
          full_name: profileData.full_name,
          avatar_url: profileData.avatar_url,
          phone: profileData.phone,
          is_active: profileData.is_active ?? true,
        };
        setProfile((previous) => keepSameProfile(previous, nextProfile));
      }

      // Fetch role - try RPC first, fallback to direct query
      const { data: roleData } = await supabase.rpc("get_user_role", { _user_id: userId });

      if (roleData) {
        setRole(roleData as AppRole);
      } else {
        // Fallback: direct query to user_roles table
        const { data: roleRow } = await supabase
          .from("user_roles")
          .select("role")
          .eq("user_id", userId)
          .single();
        if (roleRow?.role) {
          setRole(roleRow.role as AppRole);
        }
      }
    } catch (error) {
      console.error("Error fetching user data:", error);
    } finally {
      setRoleResolved(true);
    }
  };

  // Daily login logging helper
  const logDailyLogin = async (sess: Session) => {
    const todayKey = `login_logged_${sess.user.id}_${new Date().toISOString().split("T")[0]}`;
    if (sessionStorage.getItem(todayKey)) return;
    sessionStorage.setItem(todayKey, "1");

    try {
      const { data, error: fnError } = await supabase.functions.invoke("log-login", {
        body: {
          user_id: sess.user.id,
          user_email: sess.user.email || "",
          user_agent: navigator.userAgent,
        },
      });

      if (fnError) {
        console.error("Daily login log failed:", fnError);
        return;
      }

      // Set clock-in prompt flag if applicable
      if (data?.first_login_today && data?.should_prompt_clock_in) {
        sessionStorage.setItem("should_prompt_clock_in", "true");
      }
    } catch (e) {
      console.error("Daily login logging error:", e);
    }
  };

  useEffect(() => {
    // Set up auth state listener FIRST
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, session) => {
        setSession((previous) => keepSameSession(previous, session));
        // Opening the tab again re-announces the same person: keep the same object so nothing reloads.
        // A USER_UPDATED that only mirrors per-device bell state (notifications_cleared_at) keeps the
        // previous reference too, so the 20+ hooks keyed on `user` do not re-fetch on a bell clear.
        const incomingUser = session?.user ?? null;
        const previousUser = userRef.current;
        const resolvedUser = keepSameUser(previousUser, incomingUser, event);
        userRef.current = resolvedUser;
        setUser(resolvedUser);

        // Defer Supabase calls with setTimeout to prevent deadlock
        if (session?.user) {
          // A USER_UPDATED that resolved to the exact same person (identity
          // unchanged, only notifications_cleared_at moved) needs no refetch:
          // the profile and role cannot have changed either.
          const identityUnchanged = event === "USER_UPDATED" && resolvedUser === previousUser;
          if (!identityUnchanged) {
            setRoleResolved(false);
            setTimeout(() => {
              fetchUserData(session.user.id);
            }, 0);
          }
          // Log daily login for session restores too
          if (event === "SIGNED_IN" || event === "TOKEN_REFRESHED" || event === "INITIAL_SESSION") {
            setTimeout(() => logDailyLogin(session), 100);
          }
        } else {
          setProfile(null);
          setRole(null);
          setRoleResolved(true);
        }

        if (event === "SIGNED_OUT") {
          // Shared phones: wipe the signing-out user's per-device bell keys so
          // the next account starts from a spotless notification state.
          clearUserLocalNotificationKeys(previousUser?.id ?? null);
          setProfile(null);
          setRole(null);
          setRoleResolved(true);
        }
      }
    );

    // THEN check for existing session
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession((previous) => keepSameSession(previous, session));
      const resolvedUser = keepSameUser(userRef.current, session?.user ?? null);
      userRef.current = resolvedUser;
      setUser(resolvedUser);

      if (session?.user) {
        setRoleResolved(false);
        fetchUserData(session.user.id);
        // Also trigger daily login for persisted sessions
        setTimeout(() => logDailyLogin(session), 100);
      } else {
        setRoleResolved(true);
      }

      setLoading(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  const signIn = async (email: string, password: string) => {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    // Daily login will be handled by onAuthStateChange SIGNED_IN event
    return { error };
  };

  const signUp = async (email: string, password: string, fullName?: string) => {
    const redirectUrl = `${window.location.origin}/`;

    const { error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: redirectUrl,
        data: {
          full_name: fullName || email,
        },
      },
    });
    return { error };
  };

  const signOut = async () => {
    // Shared phones: the local bell keys are wiped before the auth event so the
    // next sign-in on this device never inherits the previous account's state.
    clearUserLocalNotificationKeys(userRef.current?.id ?? null);
    await supabase.auth.signOut();
  };

  const hasRole = (checkRole: AppRole): boolean => {
    if (!role) return false;

    const roleHierarchy: AppRole[] = [
      "super_admin",
      "admin",
      "manager",
      "sales_user",
      "field_agent",
      "sales_viewer",
    ];

    const userRoleIndex = roleHierarchy.indexOf(role);
    const checkRoleIndex = roleHierarchy.indexOf(checkRole);

    return userRoleIndex <= checkRoleIndex;
  };

  const isAdmin = (): boolean => {
    return role === "super_admin" || role === "admin";
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        profile,
        role,
        roleResolved,
        loading,
        signIn,
        signUp,
        signOut,
        hasRole,
        isAdmin,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
