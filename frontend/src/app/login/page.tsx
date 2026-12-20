"use client";

import { useState } from "react";
import { createBrowserClient } from "@supabase/ssr";
import { Loader2 } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";

export default function LoginPage() {
  const [loading, setLoading] = useState(false);

  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL || "https://ndlkqcwjwfcwgectcuno.supabase.co";
  const supabaseKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    "dummy-key";

  const supabase = createBrowserClient(supabaseUrl, supabaseKey);

  const handleGoogleLogin = async () => {
    setLoading(true);
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback`,
        },
      });
      if (error) throw error;
    } catch (error) {
      console.error("Error logging in:", error);
      alert("Error logging in. Check console for details");
      setLoading(false);
    }
  };

  return (
    <main className="min-h-screen flex items-center justify-center bg-bg px-6 py-12">
      <div
        className="max-w-sm w-full bg-card border border-hairline border-l-2 border-l-accent-rule p-8 rounded-2xl animate-rise-in"
        style={{ boxShadow: "var(--shadow-float)" }}
      >
        <div className="flex items-center gap-2 mb-6">
          <BrandMark />
          <span className="text-[16px] font-medium leading-none tracking-[-0.01em] text-fg">
            FiscalAgent
          </span>
        </div>

        <h1 className="text-[24px] font-medium leading-[1.2] tracking-[-0.02em] text-fg">
          Sign in
        </h1>
        <p className="mt-2 text-[14px] leading-5 text-fg-secondary mb-8">
          Query annual reports with verbatim, page-cited evidence
        </p>

        <button
          type="button"
          onClick={handleGoogleLogin}
          disabled={loading}
          className="w-full h-10 flex items-center justify-center gap-2 bg-bg hover:bg-raised border border-hairline hover:border-hairline-strong text-fg text-[14px] font-medium rounded-lg active:scale-[0.98] transition-[background-color,border-color,transform] duration-150 ease-[var(--ease-out-quart)] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
        >
          {loading ? (
            <Loader2
              size={16}
              strokeWidth={1.5}
              className="animate-spin text-accent"
              aria-hidden="true"
            />
          ) : (
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
              <path
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                fill="#4285F4"
              />
              <path
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                fill="#34A853"
              />
              <path
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                fill="#FBBC05"
              />
              <path
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                fill="#EA4335"
              />
            </svg>
          )}
          <span>Continue with Google</span>
        </button>
      </div>
    </main>
  );
}
