"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export interface VisibilitySource {
  getVisibilityState: () => DocumentVisibilityState;
  addVisibilityListener: (listener: () => void) => () => void;
}

export interface PollingControllerOptions {
  intervalMs: number;
  task: (signal: AbortSignal, isManual: boolean) => Promise<void>;
  enabled?: boolean;
  runImmediately?: boolean;
  visibility?: VisibilitySource;
  onVisibilityPausedChange?: (paused: boolean) => void;
  onInFlightChange?: (inFlight: boolean) => void;
}

export interface PollingController {
  start: () => void;
  stop: () => void;
  triggerNow: () => Promise<void>;
  isInFlight: () => boolean;
}

function getBrowserVisibilitySource(): VisibilitySource {
  return {
    getVisibilityState: () =>
      typeof document === "undefined" ? "visible" : document.visibilityState,
    addVisibilityListener: (listener) => {
      if (typeof document === "undefined") {
        return () => undefined;
      }
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
  };
}

/**
 * Pure, framework-agnostic polling controller that prevents overlapping requests,
 * cancels in-flight work via AbortController on stop, and pauses while hidden.
 */
export function createPollingController(
  options: PollingControllerOptions,
): PollingController {
  const {
    intervalMs,
    task,
    enabled = true,
    runImmediately = true,
    visibility = getBrowserVisibilitySource(),
    onVisibilityPausedChange,
    onInFlightChange,
  } = options;

  let timerId: ReturnType<typeof setInterval> | null = null;
  let activeController: AbortController | null = null;
  let removeVisibilityListener: (() => void) | null = null;
  let disposed = false;
  let started = false;
  let inFlight = false;

  const setInFlight = (next: boolean) => {
    inFlight = next;
    onInFlightChange?.(next);
  };

  const clearTimer = () => {
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
  };

  const runTick = async (isManual: boolean) => {
    if (disposed || inFlight) {
      return;
    }
    if (!isManual && visibility.getVisibilityState() === "hidden") {
      return;
    }

    const controller = new AbortController();
    activeController = controller;
    setInFlight(true);

    try {
      await task(controller.signal, isManual);
    } finally {
      if (activeController === controller) {
        activeController = null;
      }
      if (!disposed) {
        setInFlight(false);
      } else {
        inFlight = false;
      }
    }
  };

  const scheduleTimer = () => {
    clearTimer();
    if (!enabled || disposed) {
      return;
    }
    if (visibility.getVisibilityState() === "hidden") {
      onVisibilityPausedChange?.(true);
      return;
    }
    onVisibilityPausedChange?.(false);
    timerId = setInterval(() => {
      void runTick(false);
    }, intervalMs);
  };

  const handleVisibilityChange = () => {
    if (!started || disposed || !enabled) {
      return;
    }
    if (visibility.getVisibilityState() === "hidden") {
      clearTimer();
      onVisibilityPausedChange?.(true);
      return;
    }
    onVisibilityPausedChange?.(false);
    void runTick(false);
    scheduleTimer();
  };

  return {
    start() {
      if (started || disposed || !enabled) {
        return;
      }
      started = true;
      removeVisibilityListener = visibility.addVisibilityListener(
        handleVisibilityChange,
      );
      if (visibility.getVisibilityState() === "hidden") {
        onVisibilityPausedChange?.(true);
      } else {
        onVisibilityPausedChange?.(false);
        if (runImmediately) {
          void runTick(false);
        }
        scheduleTimer();
      }
    },
    stop() {
      disposed = true;
      clearTimer();
      if (removeVisibilityListener) {
        removeVisibilityListener();
        removeVisibilityListener = null;
      }
      if (activeController) {
        activeController.abort();
        activeController = null;
      }
      inFlight = false;
    },
    async triggerNow() {
      if (disposed) {
        return;
      }
      await runTick(true);
    },
    isInFlight() {
      return inFlight;
    },
  };
}

export interface UsePollingOptions {
  intervalMs?: number;
  enabled?: boolean;
  onPoll: (signal: AbortSignal, isManual: boolean) => Promise<void>;
}

export interface UsePollingState {
  isRefreshing: boolean;
  isPausedByVisibility: boolean;
  refresh: () => Promise<void>;
}

/**
 * React hook for visibility-aware polling with overlap prevention and AbortController cleanup.
 */
export function usePolling({
  intervalMs = 5_000,
  enabled = true,
  onPoll,
}: UsePollingOptions): UsePollingState {
  const onPollRef = useRef(onPoll);

  useEffect(() => {
    onPollRef.current = onPoll;
  }, [onPoll]);

  const controllerRef = useRef<PollingController | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isPausedByVisibility, setIsPausedByVisibility] = useState(false);

  useEffect(() => {
    const controller = createPollingController({
      intervalMs,
      enabled,
      task: (signal, isManual) => onPollRef.current(signal, isManual),
      onVisibilityPausedChange: setIsPausedByVisibility,
      onInFlightChange: setIsRefreshing,
    });
    controllerRef.current = controller;
    controller.start();

    return () => {
      controller.stop();
      controllerRef.current = null;
    };
  }, [intervalMs, enabled]);

  const refresh = useCallback(async () => {
    if (controllerRef.current) {
      await controllerRef.current.triggerNow();
    }
  }, []);

  return {
    isRefreshing,
    isPausedByVisibility,
    refresh,
  };
}
