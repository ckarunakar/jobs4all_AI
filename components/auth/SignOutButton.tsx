"use client";

import { useState } from "react";
import { signOut } from "next-auth/react";
import { Loader2, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useSwipeStoreOptional } from "@/lib/swipe/swipeStore";

/**
 * Signs the user out and returns them to the landing page. Inside the swipe
 * store it first saves unsaved profile edits and removes the profile from
 * the browser.
 */
export function SignOutButton() {
  const store = useSwipeStoreOptional();
  const { toast } = useToast();
  const [pending, setPending] = useState(false);

  async function handleClick() {
    setPending(true);
    const finish = () => signOut({ callbackUrl: "/" });
    try {
      if (store) await store.clearProfileAndSignOut(finish);
      else await finish();
    } catch {
      setPending(false);
      toast("Couldn't sign out. Try again.", "danger");
    }
  }

  return (
    <Button variant="secondary" onClick={handleClick} disabled={pending}>
      {pending ? (
        <Loader2 className="size-4 animate-spin" />
      ) : (
        <LogOut className="size-4" />
      )}
      {pending ? "Signing out…" : "Sign out"}
    </Button>
  );
}
