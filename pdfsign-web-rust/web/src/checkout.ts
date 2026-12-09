import { useEffect, useState } from "react";
import { api } from "./api";

let checkoutFlag: Promise<boolean> | null = null;

/** Whether automatic VietQR checkout is on (cached per page load). */
export function checkoutEnabled(): Promise<boolean> {
  if (!checkoutFlag) {
    checkoutFlag = api<{ checkout?: boolean }>("/billing/plans")
      .then((r) => !!r.checkout)
      .catch(() => false);
  }
  return checkoutFlag;
}

export function useCheckoutEnabled(): boolean | null {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    checkoutEnabled().then((v) => live && setOn(v));
    return () => {
      live = false;
    };
  }, []);
  return on;
}
