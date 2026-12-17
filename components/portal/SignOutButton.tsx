"use client";

import { useRouter } from "next/navigation";
import { useAuthActions } from "@convex-dev/auth/react";
import { cn } from "@/lib/utils";

/**
 * « Se déconnecter » du portail : ferme la session puis renvoie vers /login.
 * Partagé par l'onglet Moi et l'écran de renvoi de l'app native
 * (components/layout/NativeAppGate).
 */
export function SignOutButton({ label, className }: { label: string; className?: string }) {
  const { signOut } = useAuthActions();
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={async () => {
        await signOut();
        router.push("/login");
      }}
      className={cn(
        "flex h-[52px] w-full items-center justify-center rounded-2xl border border-slate-300 bg-white text-[16px] font-semibold text-slate-900 transition-colors hover:bg-slate-50",
        className,
      )}
    >
      {label}
    </button>
  );
}
