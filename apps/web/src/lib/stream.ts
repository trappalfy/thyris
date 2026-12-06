"use client";

import type { StreamChannel, StreamMessage } from "@thyris/core";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { env } from "./env";
import { noteSlot } from "./slot";

type Listener = (m: StreamMessage) => void;

/**
 * One shared WebSocket to the indexer (`WS /stream`). Reference-counted channel subscriptions,
 * exponential reconnect, and an online flag for the offline banner (§8.7).
 */
class Stream {
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private channels = new Map<StreamChannel, number>();
  private retry = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private statusListeners = new Set<() => void>();
  online = false;

  private setOnline(v: boolean) {
    if (this.online === v) return;
    this.online = v;
    this.statusListeners.forEach((l) => l());
  }

  subscribeStatus(l: () => void) {
    this.statusListeners.add(l);
    return () => this.statusListeners.delete(l);
  }

  private connect() {
    if (!env.wsUrl || typeof window === "undefined") return;
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    const ws = new WebSocket(env.wsUrl);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.setOnline(true);
      const chans = [...this.channels.keys()];
      if (chans.length) ws.send(JSON.stringify({ op: "subscribe", channels: chans }));
      this.pingTimer = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('{"op":"ping"}'), 20_000);
    };
    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(String(e.data)) as StreamMessage;
        if ((msg.type === "hello" || msg.type === "price") && typeof msg.slot === "number") noteSlot(msg.slot);
        this.listeners.forEach((l) => l(msg));
      } catch {
        /* ignore malformed */
      }
    };
    ws.onclose = () => {
      this.setOnline(false);
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.ws = null;
      if (this.listeners.size === 0) return;
      const delay = Math.min(15_000, 500 * 2 ** this.retry++);
      this.timer = setTimeout(() => this.connect(), delay);
    };
    ws.onerror = () => ws.close();
  }

  listen(l: Listener, chans: StreamChannel[]) {
    this.listeners.add(l);
    const fresh: StreamChannel[] = [];
    for (const c of chans) {
      const n = this.channels.get(c) ?? 0;
      this.channels.set(c, n + 1);
      if (n === 0) fresh.push(c);
    }
    if (this.ws?.readyState === WebSocket.OPEN && fresh.length) this.ws.send(JSON.stringify({ op: "subscribe", channels: fresh }));
    this.connect();
    return () => {
      this.listeners.delete(l);
      const gone: StreamChannel[] = [];
      for (const c of chans) {
        const n = (this.channels.get(c) ?? 1) - 1;
        if (n <= 0) {
          this.channels.delete(c);
          gone.push(c);
        } else this.channels.set(c, n);
      }
      if (this.ws?.readyState === WebSocket.OPEN && gone.length) this.ws.send(JSON.stringify({ op: "unsubscribe", channels: gone }));
      if (this.listeners.size === 0) {
        if (this.timer) clearTimeout(this.timer);
        this.ws?.close();
      }
    };
  }
}

let stream: Stream | null = null;
export const getStream = () => (stream ??= new Stream());

/** Subscribe to stream channels for the lifetime of a component. */
export function useStream(channels: StreamChannel[], onMessage: Listener) {
  const handler = useRef(onMessage);
  handler.current = onMessage;
  const key = channels.join("|");
  useEffect(() => {
    if (!env.wsUrl) return;
    return getStream().listen((m) => handler.current(m), key ? (key.split("|") as StreamChannel[]) : []);
  }, [key]);
}

/** true while the WebSocket is connected; false when it dropped (offline banner). */
export function useStreamOnline(): boolean {
  return useSyncExternalStore(
    (cb) => getStream().subscribeStatus(cb),
    () => getStream().online,
    () => true,
  );
}
