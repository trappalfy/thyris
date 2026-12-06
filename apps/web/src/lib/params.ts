"use client";

import { DEFAULT_PARAMS, paramsFromJson, type ProtocolParams } from "@thyris/core";
import { useEffect, useState } from "react";
import { api } from "./api";
import { fetchChainParams } from "./perps";

/**
 * Protocol params for quotes. Test funds use the engine's params (GET /params), so quotes match paper
 * fills to the lamport. Real SOL uses `Config.params` read from the program, refreshed every minute,
 * because that is what the program enforces; until it answers, the indexer's params stand in.
 * Both fall back to the published defaults.
 */
let cached: ProtocolParams | null = null;
let inflight: Promise<ProtocolParams> | null = null;
let chainCached: ProtocolParams | null = null;

const CHAIN_REFRESH_MS = 60_000;

function load(): Promise<ProtocolParams> {
  inflight ??= api
    .params()
    .then((j) => (cached = paramsFromJson(j)))
    .catch(() => {
      inflight = null;
      return DEFAULT_PARAMS;
    });
  return inflight;
}

export function useProtocolParams(onChain = false): ProtocolParams {
  const [p, setP] = useState<ProtocolParams>(cached ?? DEFAULT_PARAMS);
  const [c, setC] = useState<ProtocolParams | null>(chainCached);
  useEffect(() => {
    if (cached) return;
    let on = true;
    load().then((v) => on && setP(v));
    return () => {
      on = false;
    };
  }, []);
  useEffect(() => {
    if (!onChain) return;
    let on = true;
    const read = () =>
      fetchChainParams()
        .then((v) => {
          if (on && v) setC((chainCached = v));
        })
        .catch(() => {});
    read();
    const t = setInterval(read, CHAIN_REFRESH_MS);
    return () => {
      on = false;
      clearInterval(t);
    };
  }, [onChain]);
  return onChain && c ? c : p;
}
