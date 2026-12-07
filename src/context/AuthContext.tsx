import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { DEMO_USERS } from '../data/demoData';
import { isSupabaseConfigured, supabaseClient } from '../lib/supabase';
import type { DemoUser, EmuraRole } from '../types/emura';
import {
  formatProfileLoadError,
  resolveAuthenticatedUserProfile,
  type ProfileRowLike,
  type SupabaseAuthUserLike,
} from '../utils/authProfile';

interface AuthContextValue {
  user: DemoUser | null;
  isDemoMode: boolean;
  isSupabaseReady: boolean;
  loginDemoRole: (role: EmuraRole) => void;
  loginWithSupabase: (email: string, password: string) => Promise<{ ok: boolean; message: string }>;
  requestPasswordReset: (email: string) => Promise<{ ok: boolean; message: string }>;
  switchDemoRole: (role: EmuraRole) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function resolveInitialUser(): DemoUser | null {
  if (typeof window === 'undefined' || isSupabaseConfigured) return null;
  const params = new URLSearchParams(window.location.search);
  if (params.get('autostart') === '1') {
    const requestedRole = (params.get('role')?.toUpperCase() ?? 'OWNER') as EmuraRole;
    if (requestedRole in DEMO_USERS) {
      return DEMO_USERS[requestedRole];
    }
    return DEMO_USERS.OWNER;
  }
  return null;
}

async function fetchVerifiedSupabaseProfile(
  authUser: SupabaseAuthUserLike
): Promise<{ ok: true; user: DemoUser } | { ok: false; message: string }> {
  if (!supabaseClient) {
    return { ok: false, message: 'Supabase client tidak tersedia.' };
  }

  // Ambil profil langsung dari public.profiles agar tidak gagal oleh relasi FK pada schema cache
  const { data: profileData, error: profileErr } = await supabaseClient
    .from('profiles')
    .select('id, tenant_id, store_id, full_name, username, role, is_active')
    .eq('id', authUser.id)
    .maybeSingle();

  if (profileErr) {
    return {
      ok: false,
      message: formatProfileLoadError(profileErr.message, profileErr.code),
    };
  }

  const rawRow = profileData as ProfileRowLike | null;
  let tenantName: string | undefined;
  let storeName: string | undefined;

  if (rawRow?.tenant_id) {
    const { data: tenantData } = await supabaseClient
      .from('tenants')
      .select('name')
      .eq('id', rawRow.tenant_id)
      .maybeSingle();
    tenantName = tenantData?.name ?? undefined;
  }

  if (rawRow?.store_id) {
    const { data: storeData } = await supabaseClient
      .from('stores')
      .select('name')
      .eq('id', rawRow.store_id)
      .maybeSingle();
    storeName = storeData?.name ?? undefined;
  }

  const resolved = resolveAuthenticatedUserProfile({
    authUser,
    profileRow: rawRow
      ? {
          id: rawRow.id,
          tenant_id: rawRow.tenant_id,
          store_id: rawRow.store_id,
          full_name: rawRow.full_name,
          username: rawRow.username,
          role: rawRow.role,
          is_active: rawRow.is_active,
          tenant_name: tenantName,
          store_name: storeName,
        }
      : null,
  });

  if (!resolved.ok) {
    return { ok: false, message: resolved.reason };
  }

  return { ok: true, user: resolved.user };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<DemoUser | null>(() => resolveInitialUser());

  useEffect(() => {
    if (!isSupabaseConfigured || !supabaseClient) return;
    let active = true;

    supabaseClient.auth.getSession().then(async ({ data }) => {
      if (!active || !data.session?.user) return;
      const result = await fetchVerifiedSupabaseProfile(data.session.user);
      if (!active) return;
      if (result.ok) {
        setUser(result.user);
      } else {
        await supabaseClient?.auth.signOut();
        setUser(null);
      }
    });

    const { data: sub } = supabaseClient.auth.onAuthStateChange(async (event, session) => {
      if (!active) return;
      if (event === 'SIGNED_OUT' || !session?.user) {
        setUser(null);
        return;
      }
      const result = await fetchVerifiedSupabaseProfile(session.user);
      if (!active) return;
      if (result.ok) {
        setUser(result.user);
      } else {
        await supabaseClient?.auth.signOut();
        setUser(null);
      }
    });

    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  const loginDemoRole = (role: EmuraRole) => {
    if (isSupabaseConfigured) return;
    setUser(DEMO_USERS[role]);
  };

  const switchDemoRole = (role: EmuraRole) => {
    if (isSupabaseConfigured) return;
    setUser(DEMO_USERS[role]);
  };

  const loginWithSupabase = async (
    email: string,
    password: string
  ): Promise<{ ok: boolean; message: string }> => {
    if (!isSupabaseConfigured || !supabaseClient) {
      return {
        ok: false,
        message:
          'Supabase belum dikonfigurasi pada environment. Gunakan tombol pratinjau Mode Demo di bawah untuk meninjau antarmuka Tahap 1.',
      };
    }

    const { data, error } = await supabaseClient.auth.signInWithPassword({
      email: email.trim(),
      password,
    });

    if (error || !data.user) {
      return {
        ok: false,
        message: error?.message ?? 'Autentikasi gagal. Periksa kembali email dan kata sandi.',
      };
    }

    const profileRes = await fetchVerifiedSupabaseProfile(data.user);
    if (!profileRes.ok) {
      await supabaseClient.auth.signOut();
      setUser(null);
      return { ok: false, message: profileRes.message };
    }

    setUser(profileRes.user);
    return { ok: true, message: 'Berhasil masuk melalui Supabase Auth.' };
  };

  const requestPasswordReset = async (
    email: string
  ): Promise<{ ok: boolean; message: string }> => {
    if (!email.trim()) {
      return { ok: false, message: 'Masukkan alamat email resmi akun Anda.' };
    }
    if (!isSupabaseConfigured || !supabaseClient) {
      return {
        ok: false,
        message:
          'Reset kata sandi melalui email hanya aktif setelah Supabase Auth dihubungkan (Mode Demo Tahap 1).',
      };
    }

    const redirectTo = `${window.location.origin}/login`;
    const { error } = await supabaseClient.auth.resetPasswordForEmail(email.trim(), {
      redirectTo,
    });

    if (error) {
      return { ok: false, message: error.message };
    }

    return {
      ok: true,
      message: 'Tautan atur ulang kata sandi telah dikirim ke email Anda.',
    };
  };

  const logout = async () => {
    if (isSupabaseConfigured && supabaseClient) {
      await supabaseClient.auth.signOut();
    }
    setUser(null);
  };

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isDemoMode: !isSupabaseConfigured,
      isSupabaseReady: isSupabaseConfigured,
      loginDemoRole,
      loginWithSupabase,
      requestPasswordReset,
      switchDemoRole,
      logout,
    }),
    [user]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth harus digunakan di dalam AuthProvider');
  }
  return ctx;
}
