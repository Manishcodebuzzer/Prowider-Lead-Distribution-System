import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createPollingController,
  type VisibilitySource,
} from "@/components/dashboard/use-polling";

function createFakeVisibility(initial: DocumentVisibilityState = "visible") {
  let state: DocumentVisibilityState = initial;
  const listeners = new Set<() => void>();

  const source: VisibilitySource = {
    getVisibilityState: () => state,
    addVisibilityListener: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  return {
    source,
    setState(next: DocumentVisibilityState) {
      state = next;
      for (const listener of listeners) {
        listener();
      }
    },
    listenerCount: () => listeners.size,
  };
}

describe("createPollingController", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs immediately and polls at the configured interval", async () => {
    const visibility = createFakeVisibility("visible");
    const task = vi.fn(async () => undefined);

    const controller = createPollingController({
      intervalMs: 5_000,
      task,
      visibility: visibility.source,
    });

    controller.start();
    await Promise.resolve();
    expect(task).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(task).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(task).toHaveBeenCalledTimes(3);

    controller.stop();
  });

  it("pauses when tab is hidden and resumes with a refresh when visible again", async () => {
    const visibility = createFakeVisibility("visible");
    const pausedStates: boolean[] = [];
    const task = vi.fn(async () => undefined);

    const controller = createPollingController({
      intervalMs: 5_000,
      task,
      visibility: visibility.source,
      onVisibilityPausedChange: (paused) => pausedStates.push(paused),
    });

    controller.start();
    await Promise.resolve();
    expect(task).toHaveBeenCalledTimes(1);

    visibility.setState("hidden");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(task).toHaveBeenCalledTimes(1);
    expect(pausedStates.at(-1)).toBe(true);

    visibility.setState("visible");
    await Promise.resolve();
    expect(task).toHaveBeenCalledTimes(2);
    expect(pausedStates.at(-1)).toBe(false);

    controller.stop();
    expect(visibility.listenerCount()).toBe(0);
  });

  it("prevents overlapping requests and aborts in-flight work on stop", async () => {
    const visibility = createFakeVisibility("visible");
    const capture: {
      signal: AbortSignal | null;
      resolve: (() => void) | null;
    } = {
      signal: null,
      resolve: null,
    };

    const task = vi.fn(
      (signal: AbortSignal) =>
        new Promise<void>((resolve) => {
          capture.signal = signal;
          capture.resolve = resolve;
        }),
    );

    const controller = createPollingController({
      intervalMs: 5_000,
      task,
      visibility: visibility.source,
    });

    controller.start();
    expect(task).toHaveBeenCalledTimes(1);
    expect(controller.isInFlight()).toBe(true);

    // Next interval fires while previous request is still running -> skipped.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(task).toHaveBeenCalledTimes(1);

    // Manual trigger also skips while in flight.
    await controller.triggerNow();
    expect(task).toHaveBeenCalledTimes(1);

    // Stopping aborts the active signal and cleans up timers/listeners.
    controller.stop();
    expect(capture.signal?.aborted).toBe(true);
    capture.resolve?.();
    await Promise.resolve();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(task).toHaveBeenCalledTimes(1);
  });
});
