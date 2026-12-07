"use client";

import { useState } from "react";
import { REAL_AVAILABLE, useSession, type Mode } from "@/lib/session";
import { Button, ButtonLink } from "@/ui/Button";
import { Modal } from "@/ui/Modal";

/**
 * Test funds | Real SOL (§4.2). Going to Real SOL always asks first; back to Test funds is instant.
 * Until both programs are on chain, Real SOL explains that it opens at launch and keeps test funds.
 */
export function ModeSwitch({ className = "" }: { className?: string }) {
  const { mode, setMode } = useSession();
  const [ask, setAsk] = useState(false);
  const pick = (m: Mode) => {
    if (m === mode) return;
    if (m === "real") setAsk(true);
    else setMode("test");
  };
  return (
    <>
      <div role="radiogroup" aria-label="Money" className={`t-seg t-mode ${className}`}>
        <button type="button" role="radio" aria-checked={mode === "test"} data-mode="test" onClick={() => pick("test")}>
          Test funds
        </button>
        <button type="button" role="radio" aria-checked={mode === "real"} data-mode="real" onClick={() => pick("real")}>
          Real SOL
        </button>
      </div>
      <Modal open={ask} onClose={() => setAsk(false)} title={REAL_AVAILABLE ? "Trade with real SOL" : "Real SOL opens at launch"} width={420}>
        <div className="t-dialog">
          {REAL_AVAILABLE ? (
            <>
              <p>
                In this mode your orders use real SOL from your vault on Solana. Prices and rules are the same as with test funds, but gains and
                losses are real, including the loss of your margin.
              </p>
              <p className="t-muted">Your wallet signs every trade. Money only leaves the vault with your vault key.</p>
              <div className="t-dialog-act">
                <Button
                  variant="light"
                  size="sm"
                  onClick={() => {
                    setMode("real");
                    setAsk(false);
                  }}
                >
                  Use real SOL
                </Button>
                <Button variant="quiet" size="sm" onClick={() => setAsk(false)}>
                  Stay on test funds
                </Button>
              </div>
            </>
          ) : (
            <>
              <p>The trading program is not on Solana yet, so there is no real SOL to trade with. Test funds use the same live prices and rules.</p>
              <div className="t-dialog-act">
                <Button variant="quiet" size="sm" onClick={() => setAsk(false)}>
                  Keep test funds
                </Button>
                <ButtonLink variant="quiet" size="sm" href="/docs/vault" onClick={() => setAsk(false)}>
                  How the vault works
                </ButtonLink>
              </div>
            </>
          )}
        </div>
      </Modal>
    </>
  );
}
